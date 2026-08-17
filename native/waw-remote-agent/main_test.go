package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestResolveInsideFence(t *testing.T) {
	dir := t.TempDir()
	a := newAgent(dir, "t", "id", &stdioWriter{w: io.Discard})
	if _, err := a.resolveInside(filepath.Join(dir, "..", "outside")); err == nil {
		t.Fatal("expected fence error")
	}
	got, err := a.resolveInside("nested/file.txt")
	if err != nil {
		t.Fatal(err)
	}
	want := filepath.Join(dir, "nested", "file.txt")
	if got != want {
		t.Fatalf("got %s want %s", got, want)
	}
}

func TestFrameRoundtripPing(t *testing.T) {
	dir := t.TempDir()
	token := "tok"
	stdinR, stdinW := io.Pipe()
	var out bytes.Buffer
	a := newAgent(dir, token, "aid", &stdioWriter{w: &out})
	errCh := make(chan error, 1)
	go func() { errCh <- a.serveStdio(stdinR) }()

	req, _ := json.Marshal(request{ID: "1", Method: "ping", Token: token})
	var hdr [4]byte
	binary.BigEndian.PutUint32(hdr[:], uint32(len(req)))
	_, _ = stdinW.Write(hdr[:])
	_, _ = stdinW.Write(req)

	deadline := time.Now().Add(2 * time.Second)
	for out.Len() < 5 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if out.Len() < 5 {
		t.Fatal("no frame")
	}
	n := binary.BigEndian.Uint32(out.Bytes()[:4])
	body := out.Bytes()[4 : 4+n]
	var resp response
	if err := json.Unmarshal(body, &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || resp.ID != "1" {
		t.Fatalf("%+v", resp)
	}
	_ = stdinW.Close()
	select {
	case <-errCh:
	case <-time.After(time.Second):
	}
	_ = context.Background
}

func TestExecEcho(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command("bash", "-lc", "echo hello-remote")
	cmd.Dir = dir
	stdout, stderr, err := runCapture(cmd)
	if err != nil {
		t.Fatal(err, stderr)
	}
	if stdout != "hello-remote\n" {
		t.Fatalf("stdout=%q", stdout)
	}
}
