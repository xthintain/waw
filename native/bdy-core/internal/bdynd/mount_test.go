package bdynd

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestMountFreshInitCreatesFirstGitNode(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "app.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	got, err := MountEngineeringTree(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if got.Origin != OriginFreshInit || !got.BackupOnce || got.Imported != 1 {
		t.Fatalf("mount=%+v", got)
	}
	if !HasGit(root) {
		t.Fatal("expected git init")
	}
	nodes, err := store.ListAllNodes()
	if err != nil || len(nodes) != 1 {
		t.Fatalf("nodes=%d err=%v", len(nodes), err)
	}
	again, err := MountEngineeringTree(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if !again.AlreadyBackedUp || len(again.ObjectIDs) != 0 {
		t.Fatalf("second mount must not re-backup: %+v", again)
	}
}

func TestMountGitImportInheritsLogAndWorktrees(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	runGit(t, root, "checkout", "-b", "feature")
	writeGitFileAndCommit(t, root, "b.txt", "two", "feature")
	runGit(t, root, "checkout", "main")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	got, err := MountEngineeringTree(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if got.Origin != OriginGitImport || got.Imported != 2 || !got.BackupOnce {
		t.Fatalf("mount=%+v", got)
	}
	trees, err := listGitWorktrees(root)
	if err != nil {
		t.Fatal(err)
	}
	foundFeature := false
	for _, wt := range trees {
		if wt.Branch == "feature" {
			foundFeature = true
		}
	}
	if !foundFeature {
		t.Fatalf("expected feature worktree: %+v", trees)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	var roots, later int
	for _, node := range nodes {
		if node.ParentID == "" {
			roots++
			if node.ManifestOID == "" {
				t.Fatalf("root git node must be a complete snapshot: %+v", node)
			}
			continue
		}
		later++
		if node.ManifestOID != "" {
			t.Fatalf("non-root git node should stay a pointer: %+v", node)
		}
	}
	if roots != 1 || later != 1 {
		t.Fatalf("roots=%d later=%d nodes=%d", roots, later, len(nodes))
	}
}

func TestMountResumeDoesNotRewriteOrigin(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "app.txt"), []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	if _, err := MountEngineeringTree(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	st, err := ReadOriginState(r)
	if err != nil || st.Origin != OriginFreshInit {
		t.Fatalf("origin=%+v err=%v", st, err)
	}
	if _, err := MountEngineeringTree(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	st, err = ReadOriginState(r)
	if err != nil || st.Origin != OriginFreshInit {
		t.Fatalf("origin overwritten: %+v", st)
	}
}

func TestMountResumeStillCapturesMissingFullBackup(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	writeGitFileAndCommit(t, root, "b.txt", "two", "second")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	if _, err := ImportLocalGitHistory(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	got, err := MountEngineeringTree(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if got.Origin != OriginAgentResume || !got.BackupOnce || got.BackupManifestOID == "" {
		t.Fatalf("resume without origin.json must still full-backup: %+v", got)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	var rootNode timeline.NodeMeta
	found := false
	for _, node := range nodes {
		if node.ParentID == "" {
			rootNode = node
			found = true
			break
		}
	}
	if !found || rootNode.ManifestOID == "" {
		t.Fatalf("missing initial complete project node: %+v", nodes)
	}
}
