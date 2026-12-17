package bdynd

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func manifestWithPath(path, oid, sha string, size int64, mode uint32) SnapshotManifest {
	return SnapshotManifest{Version: 1, Files: []SnapshotFileEntry{{
		Path: path, OID: oid, SHA256: sha, Size: size, Mode: mode,
	}}}
}

func TestReadSnapshotManifestRejectsProtectedAndTraversalPaths(t *testing.T) {
	r := newTestRepo(t)
	store := newGitTimelineStore(t, r)
	valid := strings.Repeat("a", 64)
	cases := []string{
		".git/hooks/post-commit", ".git/config", ".bdynd/config.json",
		"sub/.bdynd/restore-transaction.json", ".GIT/config",
		"node_modules/pkg/index.js", "../escape.txt", "/abs.txt",
		"a/../../escape.txt", "bad\x00name", "bad\nname",
	}
	for _, path := range cases {
		payload, err := json.Marshal(manifestWithPath(path, "sha256:"+valid, valid, 1, 0o644))
		if err != nil {
			t.Fatal(err)
		}
		ref, err := store.WriteContentObject(payload, "")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ReadSnapshotManifest(store, ref.ObjectID); err == nil {
			t.Fatalf("ReadSnapshotManifest accepted unsafe path %q", path)
		}
	}
}

func TestRestoreManifestRejectsProtectedGitHookWithoutTouchingIt(t *testing.T) {
	r := newTestRepo(t)
	hooksDir := filepath.Join(r.Root, ".git", "hooks")
	if err := os.MkdirAll(hooksDir, 0o755); err != nil {
		t.Fatal(err)
	}
	hookPath := filepath.Join(hooksDir, "post-commit")
	if err := os.WriteFile(hookPath, []byte("#!/bin/sh\necho original\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	payloadRef, err := store.WriteContentObject([]byte("#!/bin/sh\necho pwned\n"), "")
	if err != nil {
		t.Fatal(err)
	}
	manifest := manifestWithPath(".git/hooks/post-commit", payloadRef.ObjectID, payloadRef.SHA256, int64(payloadRef.Size), 0o755)
	manifestOID := storeManifestForTestWithStore(t, store, manifest)
	if err := RestoreWorkingTreeManifest(context.Background(), r, store, manifestOID); err == nil {
		t.Fatal("restore must reject .git hook manifest entry")
	}
	data, err := os.ReadFile(hookPath)
	if err != nil || string(data) != "#!/bin/sh\necho original\n" {
		t.Fatalf("protected hook was modified: %q err=%v", data, err)
	}
}

func storeManifestForTestWithStore(t *testing.T, store *timeline.Store, manifest SnapshotManifest) string {
	t.Helper()
	payload, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	ref, err := store.WriteContentObject(payload, "")
	if err != nil {
		t.Fatal(err)
	}
	return ref.ObjectID
}

func TestRestoreManifestRejectsSymlinkEscape(t *testing.T) {
	r := newTestRepo(t)
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(r.Root, "escape")); err != nil {
		t.Logf("skipping symlink restore assertion: %v", err)
		return
	}
	store := newGitTimelineStore(t, r)
	ref, err := store.WriteContentObject([]byte("evil"), "")
	if err != nil {
		t.Fatal(err)
	}
	manifest := manifestWithPath("escape/victim.txt", ref.ObjectID, ref.SHA256, int64(ref.Size), 0o644)
	manifestOID := storeManifestForTestWithStore(t, store, manifest)
	if err := RestoreWorkingTreeManifest(context.Background(), r, store, manifestOID); err == nil {
		t.Fatal("restore must refuse writing through a symlinked parent directory")
	}
	data, err := os.ReadFile(outsideFile)
	if err != nil || string(data) != "keep" {
		t.Fatalf("outside file was modified: %q err=%v", data, err)
	}
}

func TestRestoreTransactionApplyRejectsProtectedManifestPath(t *testing.T) {
	r := newTestRepo(t)
	gitDir := filepath.Join(r.Root, ".git")
	if err := os.MkdirAll(gitDir, 0o755); err != nil {
		t.Fatal(err)
	}
	configPath := filepath.Join(gitDir, "config")
	if err := os.WriteFile(configPath, []byte("[core]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	tx := &WorkingTreeRestoreTransaction{
		repo:     r,
		manifest: manifestWithPath(".git/config", "sha256:"+strings.Repeat("b", 64), strings.Repeat("b", 64), 1, 0o644),
		stage:    t.TempDir(),
		phase:    RestorePhasePrepared,
	}
	if err := tx.Apply(); err == nil {
		t.Fatal("Apply must reject protected manifest paths")
	}
	data, err := os.ReadFile(configPath)
	if err != nil || string(data) != "[core]\n" {
		t.Fatalf(".git/config was modified: %q err=%v", data, err)
	}
}

func writeRestoreJournalForTest(t *testing.T, r Repo, journal restoreJournal) {
	t.Helper()
	data, err := json.Marshal(journal)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(r.restoreJournalPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.restoreJournalPath(), data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func newRestoreVictim(t *testing.T, r Repo) (string, string) {
	t.Helper()
	path := filepath.Join(filepath.Dir(r.Root), "restore-victim-"+filepath.Base(r.Root)+".txt")
	if err := os.WriteFile(path, []byte("safe"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(path) })
	rel, err := filepath.Rel(r.Root, path)
	if err != nil {
		t.Fatal(err)
	}
	return path, filepath.ToSlash(rel)
}

func TestRecoverPendingRestoreRejectsTraversalJournal(t *testing.T) {
	r := newTestRepo(t)
	victim, relVictim := newRestoreVictim(t, r)
	stage := filepath.Join(filepath.Dir(r.Root), ".bdynd-restore-stage-test")
	cases := []restoreJournal{
		{Phase: RestorePhaseApplied, Stage: stage, Applied: []string{relVictim}},
		{Phase: RestorePhaseApplied, Stage: stage, Applied: []string{".git/config"}},
		{Phase: RestorePhaseApplied, Stage: stage, Moved: []string{relVictim}},
		{Phase: RestorePhaseApplied, Stage: stage, Applied: []string{victim}},
	}
	for i, journal := range cases {
		writeRestoreJournalForTest(t, r, journal)
		if err := RecoverPendingWorkingTreeRestore(r); err == nil {
			t.Fatalf("case %d: RecoverPendingWorkingTreeRestore accepted traversal journal", i)
		}
		data, err := os.ReadFile(victim)
		if err != nil || string(data) != "safe" {
			t.Fatalf("case %d: outside victim was modified: %q err=%v", i, data, err)
		}
		if _, err := os.Stat(r.restoreJournalPath()); !os.IsNotExist(err) {
			t.Fatalf("case %d: invalid journal was not quarantined: %v", i, err)
		}
		if _, err := os.Stat(r.restoreJournalPath() + ".invalid"); err != nil {
			t.Fatalf("case %d: quarantined journal missing: %v", i, err)
		}
	}
}

func TestRecoverPendingRestoreRejectsStageOutsideAllowedDirectory(t *testing.T) {
	r := newTestRepo(t)
	victimDir, err := os.MkdirTemp(filepath.Dir(r.Root), "bdynd-stage-victim-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(victimDir) })
	keep := filepath.Join(victimDir, "keep.txt")
	if err := os.WriteFile(keep, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeRestoreJournalForTest(t, r, restoreJournal{
		Phase: RestorePhaseApplied, Stage: victimDir, Applied: []string{"app.txt"},
	})
	if err := RecoverPendingWorkingTreeRestore(r); err == nil {
		t.Fatal("journal with a non-stage sibling path must be rejected")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("unrelated directory was removed: %v", err)
	}
}

func TestRecoverPendingRestoreQuarantinesCorruptJournal(t *testing.T) {
	r := newTestRepo(t)
	victim, _ := newRestoreVictim(t, r)
	if err := os.WriteFile(r.restoreJournalPath(), []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RecoverPendingWorkingTreeRestore(r); err == nil {
		t.Fatal("corrupt journal must return an error")
	}
	data, err := os.ReadFile(victim)
	if err != nil || string(data) != "safe" {
		t.Fatalf("victim modified: %q err=%v", data, err)
	}
	if _, err := os.Stat(r.restoreJournalPath() + ".invalid"); err != nil {
		t.Fatalf("corrupt journal not quarantined: %v", err)
	}
}

func TestRecoverPendingRestoreDoesNotFollowSymlinkParent(t *testing.T) {
	r := newTestRepo(t)
	outsideDir := t.TempDir()
	if err := os.Symlink(outsideDir, filepath.Join(r.Root, "linkdir")); err != nil {
		t.Logf("skipping symlink journal assertion: %v", err)
		return
	}
	outsideFile := filepath.Join(outsideDir, "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("safe"), 0o644); err != nil {
		t.Fatal(err)
	}
	stage := filepath.Join(filepath.Dir(r.Root), ".bdynd-restore-stage-test")
	writeRestoreJournalForTest(t, r, restoreJournal{
		Phase: RestorePhaseApplied, Stage: stage, Moved: []string{"linkdir/victim.txt"},
	})
	if err := RecoverPendingWorkingTreeRestore(r); err == nil {
		t.Fatal("rollback through symlink parent must fail")
	}
	data, err := os.ReadFile(outsideFile)
	if err != nil || string(data) != "safe" {
		t.Fatalf("outside file modified: %q err=%v", data, err)
	}
}
