package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

func TestSwitchNodeRestoresManifestAndConversationFromRemote(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	ctx := context.Background()
	dir := t.TempDir()
	mustWriteTreeRestoreFile(t, dir, "src/app.txt", "one")

	c := newTestCore(t)
	firstConversation := json.RawMessage(`{"v":1,"uiMessages":[{"id":"first","role":"user","text":"restore me"}]}`)
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "first", Conversation: firstConversation})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteTreeRestoreFile(t, dir, "src/app.txt", "two")
	mustWriteTreeRestoreFile(t, dir, "only-second.txt", "remove on restore")
	second, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "second"})
	if err != nil {
		t.Fatal(err)
	}
	if second.CommitID == first.CommitID {
		t.Fatal("distinct snapshots must have distinct node ids")
	}

	xfer := &memXfer{files: map[string][]byte{}}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	if _, err := c.flushNetdisk(ctx, dir); err != nil {
		t.Fatal(err)
	}

	// Simulate a fresh local object cache while retaining the local node index.
	if err := os.RemoveAll(filepath.Join(dir, ".bdynd", "timeline", "objects")); err != nil {
		t.Fatal(err)
	}
	mustWriteTreeRestoreFile(t, dir, "src/app.txt", "local corruption")

	out, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: first.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	mustTreeRestoreFileEqual(t, dir, "src/app.txt", "one")
	if _, err := os.Stat(filepath.Join(dir, "only-second.txt")); !os.IsNotExist(err) {
		t.Fatalf("second-only file should be removed, err=%v", err)
	}
	conversation, ok := out["conversation"]
	if !ok {
		t.Fatalf("conversation was not restored: %+v", out)
	}
	data, err := json.Marshal(conversation)
	if err != nil || string(data) != string(firstConversation) {
		t.Fatalf("conversation = %s, err=%v, want %s", data, err, firstConversation)
	}
	checkout, err := c.currentCheckout(dir)
	if err != nil {
		t.Fatal(err)
	}
	if checkout["commitId"] != first.CommitID {
		t.Fatalf("checkout=%v, want %s", checkout, first.CommitID)
	}
}

func TestRestoreRPCCommitKeepsFilesUntilSagaRecoveryFinalizesJournal(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	ctx := context.Background()
	dir := t.TempDir()
	mustWriteTreeRestoreFile(t, dir, "app.txt", "before")

	c := newTestCore(t)
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "before"})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteTreeRestoreFile(t, dir, "app.txt", "after")
	second, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "after"})
	if err != nil {
		t.Fatal(err)
	}

	prepared, err := c.prepareRestore(ctx, restorePrepareParams{Root: dir, CommitID: first.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	txID, ok := prepared["txId"].(string)
	if !ok || txID == "" {
		t.Fatalf("invalid prepare result: %#v", prepared)
	}
	if _, err := c.commitRestore(ctx, restoreFinalizeParams{Root: dir, TxID: txID}); err != nil {
		t.Fatal(err)
	}
	mustTreeRestoreFileEqual(t, dir, "app.txt", "before")
	if _, err := os.Stat(filepath.Join(dir, ".bdynd", "restore-transaction.json")); err != nil {
		t.Fatalf("committed restore journal missing: %v", err)
	}

	recovered, err := c.recoverRestoreJournal(statusParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	if recovered["phase"] != bdynd.RestorePhaseCommitted {
		t.Fatalf("recovery phase=%v, want committed", recovered["phase"])
	}
	mustTreeRestoreFileEqual(t, dir, "app.txt", "before")
	if _, err := os.Stat(filepath.Join(dir, ".bdynd", "restore-transaction.json")); !os.IsNotExist(err) {
		t.Fatalf("committed restore journal remains: %v", err)
	}
	checkout, err := c.currentCheckout(dir)
	if err != nil {
		t.Fatal(err)
	}
	if checkout["commitId"] != first.CommitID || first.CommitID == second.CommitID {
		t.Fatalf("checkout=%v first=%s second=%s", checkout, first.CommitID, second.CommitID)
	}
}

func mustWriteTreeRestoreFile(t *testing.T, root, path, value string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(path))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(value), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustTreeRestoreFileEqual(t *testing.T, root, path, want string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil || string(got) != want {
		t.Fatalf("%s=%q err=%v want=%q", path, got, err, want)
	}
}
