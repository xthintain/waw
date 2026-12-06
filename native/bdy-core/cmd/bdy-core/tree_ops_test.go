package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd/timeline"
)

func TestSnapshotListAndFork(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "readme.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	ctx := context.Background()
	conv := json.RawMessage(`{"v":1,"uiMessages":[{"id":"m1","role":"user","text":"hi"}]}`)
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "init tree", Conversation: conv})
	if err != nil {
		t.Fatal(err)
	}
	if first.Forked {
		t.Fatal("first commit must not fork")
	}
	if first.Sync.State != "queued" || first.Sync.Pending < 1 {
		t.Fatalf("expected queued local snapshot without creds: %+v", first.Sync)
	}
	if err := os.WriteFile(filepath.Join(dir, "readme.txt"), []byte("v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	second, err := c.snapshotTree(ctx, snapshotParams{
		Root:     dir,
		Message:  "continue",
		ParentID: first.CommitID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.Forked {
		t.Fatalf("linear continue forked: %+v", second)
	}
	if err := os.WriteFile(filepath.Join(dir, "readme.txt"), []byte("v3"), 0o644); err != nil {
		t.Fatal(err)
	}
	forked, err := c.snapshotTree(ctx, snapshotParams{
		Root:     dir,
		Message:  "rework from first",
		ParentID: first.CommitID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !forked.Forked {
		t.Fatalf("expected fork from older node: %+v", forked)
	}
	if forked.ParentID != first.CommitID {
		t.Fatalf("parent=%s", forked.ParentID)
	}
	list, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Nodes) != 3 {
		t.Fatalf("nodes=%d", len(list.Nodes))
	}
	sw, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: first.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(sw["conversation"])
	if len(raw) < 10 {
		t.Fatalf("conversation missing: %v", sw)
	}
	got, err := os.ReadFile(filepath.Join(dir, "readme.txt"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "v1" {
		t.Fatalf("checkout files: %q", got)
	}
}

func TestBackgroundSyncDoesNotBlockTreeList(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("local"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	started := make(chan struct{})
	release := make(chan struct{})
	xfer := &blockingXfer{memXfer: memXfer{files: map[string][]byte{}}, started: started, release: release}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	params, err := json.Marshal(snapshotParams{Root: dir, Message: "local snapshot"})
	if err != nil {
		t.Fatal(err)
	}
	resp := c.handle(context.Background(), request{ID: "snapshot", Method: "tree.snapshot", Params: params})
	if !resp.OK {
		t.Fatalf("snapshot: %s", resp.Error)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("background upload did not start")
	}

	listParams, err := json.Marshal(statusParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	listDone := make(chan response, 1)
	go func() {
		listDone <- c.handle(context.Background(), request{ID: "list", Method: "tree.list", Params: listParams})
	}()
	select {
	case list := <-listDone:
		if !list.OK {
			t.Fatalf("tree.list: %s", list.Error)
		}
	case <-time.After(300 * time.Millisecond):
		t.Fatal("tree.list blocked behind slow background upload")
	}
	close(release)
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		r, err := c.ensureRepo(dir)
		if err != nil {
			t.Fatal(err)
		}
		store, err := c.localStore(*r)
		if err != nil {
			t.Fatal(err)
		}
		w, loadErr := store.LoadSyncWait()
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		if len(w.Pending) == 0 {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("background upload did not finish")
}

type blockingXfer struct {
	memXfer
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (m *blockingXfer) UploadFile(ctx context.Context, localPath, remotePath string) error {
	m.once.Do(func() { close(m.started) })
	select {
	case <-m.release:
	case <-ctx.Done():
		return ctx.Err()
	}
	return m.memXfer.UploadFile(ctx, localPath, remotePath)
}

func TestSyncFailurePersistsStructuredBaiduDiagnostic(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("local"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir, Message: "queued"}); err != nil {
		t.Fatal(err)
	}
	c.transferFor = func() timeline.RemoteTransfer {
		return &diagnosticXfer{files: map[string][]byte{}}
	}
	if _, err := c.flushNetdisk(context.Background(), dir); err != nil {
		t.Fatal(err)
	}
	status, err := c.netdiskStatus(dir)
	if err != nil {
		t.Fatal(err)
	}
	diagnostic, ok := status["syncDiagnostic"].(*timeline.SyncDiagnostic)
	if !ok || diagnostic == nil {
		t.Fatalf("missing diagnostic: %#v", status)
	}
	if diagnostic.Stage != "content_object_upload" || diagnostic.Provider != "baidu" || diagnostic.ErrorKind != "errno" || diagnostic.ErrorCode != "-9" || diagnostic.RequestID != "req-safe" || diagnostic.HTTPStatus != 200 {
		t.Fatalf("unexpected diagnostic: %#v", diagnostic)
	}
	if diagnostic.Message != "permission denied" {
		t.Fatalf("diagnostic message=%q", diagnostic.Message)
	}
	if status["syncAttempt"] != 1 {
		t.Fatalf("attempt=%v", status["syncAttempt"])
	}
}

type diagnosticXfer struct {
	files       map[string][]byte
	uploadCalls int
	failed      bool
}

func (m *diagnosticXfer) UploadFile(_ context.Context, localPath, remotePath string) error {
	m.uploadCalls++
	// Fail the first content object, not a fixed call index: publishing the
	// project identity and branch index adds uploads that must not change which
	// stage the diagnostic reports.
	if !m.failed && strings.Contains(remotePath, "/objects/") {
		m.failed = true
		return &baidu.APIError{Code: -9, Kind: "errno", Message: "permission denied", RequestID: "req-safe", HTTPStatus: 200}
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	m.files[remotePath] = data
	return nil
}
func (m *diagnosticXfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	data, ok := m.files[remotePath]
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}
func (m *diagnosticXfer) Exists(_ context.Context, _ string) (bool, error) {
	return false, nil
}
func (m *diagnosticXfer) ListFiles(_ context.Context, _ string) ([]string, error) { return nil, nil }
func (m *diagnosticXfer) DeleteFiles(_ context.Context, _ []string) error         { return nil }

func TestTreeListConsumesExternalGitCommits(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	runTreeGit(t, dir, "init", "--initial-branch=main")
	runTreeGit(t, dir, "config", "user.name", "Tree Test")
	runTreeGit(t, dir, "config", "user.email", "tree@example.com")

	c := newTestCore(t)
	params, err := json.Marshal(statusParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	if resp := c.handle(context.Background(), request{ID: "init", Method: "tree.list", Params: params}); !resp.OK {
		t.Fatalf("initialize tree.list: %s", resp.Error)
	}
	if err := os.WriteFile(filepath.Join(dir, "external.txt"), []byte("external"), 0o644); err != nil {
		t.Fatal(err)
	}
	runTreeGit(t, dir, "add", "external.txt")
	runTreeGit(t, dir, "commit", "-m", "external commit")

	resp := c.handle(context.Background(), request{ID: "list", Method: "tree.list", Params: params})
	if !resp.OK {
		t.Fatalf("tree.list: %s", resp.Error)
	}
	list, ok := resp.Result.(listResult)
	if !ok || len(list.Nodes) != 1 {
		t.Fatalf("unexpected tree.list result: %#v", resp.Result)
	}
	node := list.Nodes[0]
	if node.GitSHA == "" || node.CommitID != "git:"+node.GitSHA || node.Message != "external commit" {
		t.Fatalf("unexpected Git timeline node: %+v", node)
	}
}

func runTreeGit(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}

type memXfer struct {
	mu    sync.Mutex
	files map[string][]byte
}

func (m *memXfer) UploadFile(_ context.Context, localPath, remotePath string) error {
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.files == nil {
		m.files = map[string][]byte{}
	}
	m.files[remotePath] = data
	return nil
}
func (m *memXfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	m.mu.Lock()
	data, ok := m.files[remotePath]
	m.mu.Unlock()
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}
func (m *memXfer) Exists(_ context.Context, remotePath string) (bool, error) {
	m.mu.Lock()
	_, ok := m.files[remotePath]
	m.mu.Unlock()
	return ok, nil
}
func (m *memXfer) ListFiles(_ context.Context, _ string) ([]string, error) { return nil, nil }
func (m *memXfer) DeleteFiles(_ context.Context, _ []string) error         { return nil }

func TestFlushPendingWhenCredentialsArrive(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("n"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	ctx := context.Background()
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "parked"})
	if err != nil {
		t.Fatal(err)
	}
	if first.Sync.State != "queued" {
		t.Fatalf("%+v", first.Sync)
	}
	xfer := &memXfer{files: map[string][]byte{}}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	flushed, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if flushed["synced"].(int) < 1 {
		t.Fatalf("%v", flushed)
	}
	if len(xfer.files) == 0 {
		t.Fatal("expected uploaded remote files")
	}
}
