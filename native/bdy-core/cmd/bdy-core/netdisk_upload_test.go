package main

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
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
	c := newTestCore(t)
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

// A pending sync enqueued before LocalFileName existed still references objects
// stored under the raw `sha256:<hex>` name. The flush must upload them instead
// of auditing content_object_local_missing and publishing a branch that points
// at objects the remote never received.
func TestUploadPendingItemUploadsLegacyNamedObject(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("legacy colon file names cannot be represented on Windows")
	}
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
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
	payload := []byte(`{"version":1,"files":[]}`)
	oid := timeline.ConversationObjectID(payload)
	legacy := store.Layout.LegacyObjectPath(oid)
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	xfer := &memXfer{files: map[string][]byte{}}
	item := timeline.PendingSync{
		CommitID:  "legacy-object",
		BlockID:   "backup-once",
		Branch:    "backup",
		ObjectIDs: []string{oid},
	}
	if err := c.uploadPendingItem(ctx, store, xfer, &item, "pid-test"); err != nil {
		t.Fatal(err)
	}
	if _, ok := xfer.files[store.Remote.ObjectPath(oid)]; !ok {
		t.Fatalf("legacy object was not uploaded: %v", xfer.files)
	}
	events, err := store.ReadSyncAudit("legacy-object")
	if err != nil {
		t.Fatal(err)
	}
	for _, ev := range events {
		if ev.Stage == "content_object_local_missing" {
			t.Fatalf("legacy object was audited as missing: %+v", ev)
		}
	}
}
