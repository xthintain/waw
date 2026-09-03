package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestSnapshotListAndFork(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "readme.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newCore()
	ctx := context.Background()
	conv := json.RawMessage(`{"v":1,"uiMessages":[{"id":"m1","role":"user","text":"hi"}]}`)
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "init tree", Conversation: conv})
	if err != nil {
		t.Fatal(err)
	}
	if first.Forked {
		t.Fatal("first commit must not fork")
	}
	if first.Sync.State != "waiting" || first.Sync.Pending < 1 {
		t.Fatalf("expected local wait without creds: %+v", first.Sync)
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

type memXfer struct {
	files map[string][]byte
}

func (m *memXfer) UploadFile(_ context.Context, localPath, remotePath string) error {
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	if m.files == nil {
		m.files = map[string][]byte{}
	}
	m.files[remotePath] = data
	return nil
}
func (m *memXfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	data, ok := m.files[remotePath]
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}
func (m *memXfer) Exists(_ context.Context, remotePath string) (bool, error) {
	_, ok := m.files[remotePath]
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
	c := newCore()
	ctx := context.Background()
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "parked"})
	if err != nil {
		t.Fatal(err)
	}
	if first.Sync.State != "waiting" {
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
