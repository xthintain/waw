package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// decodeLast parses the single response a direct handler call wrote.
func decodeLast(t *testing.T, out *bytes.Buffer) response {
	t.Helper()
	raw := out.Bytes()
	if len(raw) < 5 {
		t.Fatalf("no frame written (len=%d)", len(raw))
	}
	n := binary.BigEndian.Uint32(raw[:4])
	var resp response
	if err := json.Unmarshal(raw[4:4+n], &resp); err != nil {
		t.Fatalf("bad frame: %v", err)
	}
	return resp
}

func directAgent(t *testing.T, workspace string, roots ...string) (*agent, *bytes.Buffer) {
	t.Helper()
	out := &bytes.Buffer{}
	return newAgent(workspace, "t", "id", &stdioWriter{w: out}, roots...), out
}

// A fence that only cleans paths is not a fence: a symlink INSIDE an allowed
// root can point anywhere, and writes through it land outside.
func TestResolveInsideRejectsSymlinkEscape(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlink creation needs privileges on Windows")
	}
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "escape")); err != nil {
		t.Fatal(err)
	}
	a, _ := directAgent(t, root)

	if _, err := a.resolveInside(filepath.Join("escape", "secret.txt")); err == nil {
		t.Fatal("a symlink pointing outside the root must be rejected")
	}
	// A symlink that stays inside is still usable.
	inside := filepath.Join(root, "real")
	if err := os.MkdirAll(inside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(inside, filepath.Join(root, "alias")); err != nil {
		t.Fatal(err)
	}
	if _, err := a.resolveInside(filepath.Join("alias", "ok.txt")); err != nil {
		t.Fatalf("in-root symlink should resolve: %v", err)
	}
}

// `--root` names a place the agent may WORK IN. It must not be deletable:
// remove used to guard only --workspace, so `rm -r` on an extra root wiped the
// whole tree the operator exposed.
func TestRemoveRefusesEveryConfiguredRoot(t *testing.T) {
	ws := t.TempDir()
	extra := t.TempDir()
	keep := filepath.Join(extra, "keep.txt")
	if err := os.WriteFile(keep, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	a, out := directAgent(t, ws, extra)

	params, _ := json.Marshal(removeParams{Path: extra, Recursive: true})
	a.handleRemove(request{ID: "1", Params: params})
	resp := decodeLast(t, out)
	if resp.OK {
		t.Fatal("removing a configured root must be refused")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("the root was deleted: %v", err)
	}

	// A normal file inside the root is still removable.
	out.Reset()
	victim := filepath.Join(extra, "victim.txt")
	if err := os.WriteFile(victim, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	params, _ = json.Marshal(removeParams{Path: victim})
	a.handleRemove(request{ID: "2", Params: params})
	if resp = decodeLast(t, out); !resp.OK {
		t.Fatalf("file removal failed: %s", resp.Error)
	}
}

// exec.CommandContext kills the process on deadline, so the error is also an
// *exec.ExitError. Classifying it first reported OK:true with exitCode -1.
func TestExecTimeoutIsReportedAsTimeout(t *testing.T) {
	a, out := directAgent(t, t.TempDir())
	params, _ := json.Marshal(execParams{Command: "sleep 5", TimeoutMs: 50})
	a.handleExec(request{ID: "1", Params: params})
	resp := decodeLast(t, out)
	if resp.OK {
		t.Fatal("a timed-out command must not be reported as success")
	}
	if resp.Error != "timeout" {
		t.Fatalf("error=%q, want timeout", resp.Error)
	}
}

var _ = io.Discard

type flushRecordingWriter struct {
	frames  [][]byte
	flushed bool
}

func (w *flushRecordingWriter) WriteFrame(payload []byte) error {
	w.frames = append(w.frames, append([]byte(nil), payload...))
	return nil
}

func (w *flushRecordingWriter) Flush(time.Duration) error {
	w.flushed = true
	return nil
}

func TestShutdownFlushesQueuedAckBeforeExit(t *testing.T) {
	w := &flushRecordingWriter{}
	a := newAgent(t.TempDir(), "t", "id", w)
	exited := false
	exitCode := -1
	a.exit = func(code int) {
		exited = true
		exitCode = code
		if !w.flushed {
			t.Error("agent exited before flushing queued response")
		}
	}
	a.handle(request{ID: "s1", Method: "shutdown"})
	if !exited || exitCode != 0 {
		t.Fatalf("exit called=%v code=%d, want true/0", exited, exitCode)
	}
	if !w.flushed || len(w.frames) == 0 {
		t.Fatalf("flushed=%v frames=%d, want true and non-empty", w.flushed, len(w.frames))
	}
}

func TestReadFileTooLargeReturnsExplicitError(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "big.bin")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(maxFrameBytes + 1); err != nil {
		_ = f.Close()
		t.Skipf("cannot create sparse large file: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	a, out := directAgent(t, dir)
	params, _ := json.Marshal(pathParams{Path: "big.bin"})
	a.handleRead(request{ID: "r1", Params: params})
	resp := decodeLast(t, out)
	if resp.OK {
		t.Fatal("oversized read_file must return an error")
	}
	if !strings.Contains(resp.Error, "too large") {
		t.Fatalf("error=%q, want explicit too-large error", resp.Error)
	}
}

type failOnceFrameWriter struct {
	buf    bytes.Buffer
	failed bool
}

func (w *failOnceFrameWriter) WriteFrame(payload []byte) error {
	if !w.failed {
		w.failed = true
		return errors.New("writer unavailable")
	}
	return writeFrame(&w.buf, payload)
}

func TestReadFileWriteFailureReturnsStructuredError(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "ok.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	w := &failOnceFrameWriter{}
	a := newAgent(dir, "t", "id", w)
	params, _ := json.Marshal(pathParams{Path: "ok.txt"})
	a.handleRead(request{ID: "r2", Params: params})
	resp := decodeLast(t, &w.buf)
	if resp.OK || resp.ID != "r2" {
		t.Fatalf("response = %+v, want structured error for r2", resp)
	}
	if !strings.Contains(resp.Error, "write response") {
		t.Fatalf("error=%q, want write response failure", resp.Error)
	}
}

func TestWriteFileRejectsSymlinkDestination(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	link := filepath.Join(root, "link.txt")
	target := filepath.Join(outside, "pwned.txt")
	if err := os.Symlink(target, link); err != nil {
		t.Skipf("symlink creation unavailable: %v", err)
	}
	a, out := directAgent(t, root)
	params, _ := json.Marshal(pathParams{Path: "link.txt", Content: "evil"})
	a.handleWrite(request{ID: "w1", Params: params})
	resp := decodeLast(t, out)
	if resp.OK {
		t.Fatal("write through symlink must be refused")
	}
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		t.Fatalf("target outside root was created: %v", err)
	}
	info, err := os.Lstat(link)
	if err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("symlink destination was replaced unexpectedly: info=%v err=%v", info, err)
	}
}

func TestWriteFileRejectsSymlinkParent(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "dir")); err != nil {
		t.Skipf("symlink creation unavailable: %v", err)
	}
	a, out := directAgent(t, root)
	params, _ := json.Marshal(pathParams{Path: filepath.Join("dir", "new.txt"), Content: "evil", Mkdir: true})
	a.handleWrite(request{ID: "w2", Params: params})
	resp := decodeLast(t, out)
	if resp.OK {
		t.Fatal("write through symlink parent must be refused")
	}
	if _, err := os.Lstat(filepath.Join(outside, "new.txt")); !os.IsNotExist(err) {
		t.Fatalf("file written outside root: %v", err)
	}
}

func TestWriteFileWritesRegularFileAndCreatesParents(t *testing.T) {
	root := t.TempDir()
	a, out := directAgent(t, root)
	params, _ := json.Marshal(pathParams{Path: filepath.Join("a", "b", "c.txt"), Content: "ok", Mkdir: true})
	a.handleWrite(request{ID: "w3", Params: params})
	if resp := decodeLast(t, out); !resp.OK {
		t.Fatalf("write failed: %s", resp.Error)
	}
	b, err := os.ReadFile(filepath.Join(root, "a", "b", "c.txt"))
	if err != nil || string(b) != "ok" {
		t.Fatalf("read back = %q, %v", b, err)
	}
}

func TestLimitedBufferBoundsLargeOutput(t *testing.T) {
	b := &limitedBuffer{limit: maxOutputBytes}
	chunk := bytes.Repeat([]byte("x"), 64<<10)
	total := 0
	for i := 0; i < 64; i++ {
		n, err := b.Write(chunk)
		if err != nil || n != len(chunk) {
			t.Fatalf("Write = %d, %v", n, err)
		}
		total += n
	}
	if total != 64*len(chunk) {
		t.Fatalf("written count = %d", total)
	}
	if b.buf.Len() != maxOutputBytes {
		t.Fatalf("retained bytes = %d, want %d", b.buf.Len(), maxOutputBytes)
	}
	if !b.truncated {
		t.Fatal("expected truncated flag")
	}
	out := b.String()
	if !strings.HasSuffix(out, "\n…[truncated]") || len(out) != maxOutputBytes+len("\n…[truncated]") {
		t.Fatalf("unexpected bounded output length=%d", len(out))
	}
}

func TestRunCaptureHelperWritesLargeOutput(t *testing.T) {
	if os.Getenv("WAW_LARGE_OUTPUT_HELPER") != "1" {
		t.Skip("helper process")
	}
	chunk := bytes.Repeat([]byte("z"), 32<<10)
	for i := 0; i < 32; i++ {
		if _, err := os.Stdout.Write(chunk); err != nil {
			os.Exit(2)
		}
	}
	os.Exit(0)
}

func TestRunCaptureTruncatesLargeOutput(t *testing.T) {
	cmd := exec.Command(os.Args[0], "-test.run=^TestRunCaptureHelperWritesLargeOutput$")
	cmd.Env = append(os.Environ(), "WAW_LARGE_OUTPUT_HELPER=1")
	stdout, stderr, err := runCapture(cmd)
	if err != nil {
		t.Fatalf("runCapture: %v (stderr=%q)", err, stderr)
	}
	wantLen := maxOutputBytes + len("\n…[truncated]")
	if len(stdout) != wantLen {
		t.Fatalf("stdout len = %d, want %d", len(stdout), wantLen)
	}
	if !strings.HasSuffix(stdout, "\n…[truncated]") {
		t.Fatal("stdout missing truncation marker")
	}
}
