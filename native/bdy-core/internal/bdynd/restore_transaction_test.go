package bdynd

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestPreparedManifestAbortLeavesWorktreeUnchanged(t *testing.T) {
	ctx := context.Background()
	remote := timeline.NewRemoteLayout("/apps/baiduyunStorage/nd/repos/restore-tx")
	transfer := &manifestMemoryTransfer{files: map[string][]byte{}}

	source := t.TempDir()
	sourceRepo, err := Init(source, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, source, "app.txt", "target version")
	sourceStore := mustManifestStore(t, sourceRepo, remote, transfer)
	manifestRef, refs, err := CaptureWorkingTreeManifest(sourceRepo, sourceStore)
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range refs {
		if err := transfer.UploadFile(ctx, sourceStore.Layout.ObjectPath(ref.ObjectID), remote.ObjectPath(ref.ObjectID)); err != nil {
			t.Fatal(err)
		}
	}

	target := t.TempDir()
	targetRepo, err := Init(target, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, target, "app.txt", "original version")
	targetStore := mustManifestStore(t, targetRepo, remote, transfer)
	tx, err := PrepareWorkingTreeManifestRestore(ctx, targetRepo, targetStore, manifestRef.ObjectID)
	if err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "original version")
	if err := tx.Abort(); err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "original version")
	if _, err := os.Stat(filepath.Join(target, "app.txt")); err != nil {
		t.Fatal(err)
	}
}

func TestPreparedManifestCommitAppliesAfterPrepare(t *testing.T) {
	ctx := context.Background()
	remote := timeline.NewRemoteLayout("/apps/baiduyunStorage/nd/repos/restore-tx-commit")
	transfer := &manifestMemoryTransfer{files: map[string][]byte{}}

	source := t.TempDir()
	sourceRepo, err := Init(source, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, source, "app.txt", "target version")
	sourceStore := mustManifestStore(t, sourceRepo, remote, transfer)
	manifestRef, refs, err := CaptureWorkingTreeManifest(sourceRepo, sourceStore)
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range refs {
		if err := transfer.UploadFile(ctx, sourceStore.Layout.ObjectPath(ref.ObjectID), remote.ObjectPath(ref.ObjectID)); err != nil {
			t.Fatal(err)
		}
	}

	target := t.TempDir()
	targetRepo, err := Init(target, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, target, "app.txt", "original version")
	targetStore := mustManifestStore(t, targetRepo, remote, transfer)
	tx, err := PrepareWorkingTreeManifestRestore(ctx, targetRepo, targetStore, manifestRef.ObjectID)
	if err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "original version")
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "target version")
}

func TestRecoverPendingRestoreRollsBackInterruptedApply(t *testing.T) {
	ctx := context.Background()
	remote := timeline.NewRemoteLayout("/apps/baiduyunStorage/nd/repos/restore-tx-crash")
	transfer := &manifestMemoryTransfer{files: map[string][]byte{}}

	source := t.TempDir()
	sourceRepo, err := Init(source, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, source, "app.txt", "target version")
	sourceStore := mustManifestStore(t, sourceRepo, remote, transfer)
	manifestRef, refs, err := CaptureWorkingTreeManifest(sourceRepo, sourceStore)
	if err != nil {
		t.Fatal(err)
	}
	for _, ref := range refs {
		if err := transfer.UploadFile(ctx, sourceStore.Layout.ObjectPath(ref.ObjectID), remote.ObjectPath(ref.ObjectID)); err != nil {
			t.Fatal(err)
		}
	}

	target := t.TempDir()
	targetRepo, err := Init(target, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, target, "app.txt", "original version")
	targetStore := mustManifestStore(t, targetRepo, remote, transfer)
	tx, err := PrepareWorkingTreeManifestRestore(ctx, targetRepo, targetStore, manifestRef.ObjectID)
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Apply(); err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "target version")
	mustExist(t, targetRepo.restoreJournalPath())

	// Simulate bdy-core process loss: the next process only sees the durable
	// journal and must restore the pre-transaction worktree.
	if err := RecoverPendingWorkingTreeRestore(targetRepo); err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "app.txt", "original version")
	if _, err := os.Stat(targetRepo.restoreJournalPath()); !os.IsNotExist(err) {
		t.Fatalf("restore journal remains after recovery: %v", err)
	}
}
