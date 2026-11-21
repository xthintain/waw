package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

// The git backup is queued with the pseudo block id "backup-once": its content
// objects exist locally but there is no block or timeline node to publish. It
// must upload the objects and leave branch/HEAD alone instead of retrying a
// block lookup forever.
func TestUploadPendingItemAcceptsObjectOnlyBackup(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newCore()
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "first"}); err != nil {
		t.Fatal(err)
	}
	repo, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := c.localStore(*repo)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := store.WriteContentObject([]byte(`{"version":1,"files":[]}`), "backup-once")
	if err != nil {
		t.Fatal(err)
	}

	xfer := &memXfer{files: map[string][]byte{}}
	item := timeline.PendingSync{
		CommitID:  "backup-once",
		BlockID:   "backup-once",
		Branch:    "backup",
		ObjectIDs: []string{ref.ObjectID},
	}
	if err := c.uploadPendingItem(ctx, store, xfer, &item, "pid-test"); err != nil {
		t.Fatal(err)
	}
	if _, ok := xfer.files[store.Remote.ObjectPath(ref.ObjectID)]; !ok {
		t.Fatalf("backup object was not uploaded: %v", xfer.files)
	}
}
