package bdynd

import (
	"context"
	"strings"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestImportLocalGitHistoryWalksAllLocalBranches(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	runGit(t, root, "checkout", "-b", "feature")
	writeGitFileAndCommit(t, root, "b.txt", "two", "feature work")
	runGit(t, root, "checkout", "main")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	n, err := ImportLocalGitHistory(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 {
		t.Fatalf("imported=%d want 2", n)
	}
	again, err := ImportLocalGitHistory(context.Background(), r, store)
	if err != nil || again != 0 {
		t.Fatalf("idempotent imported=%d err=%v", again, err)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 2 {
		t.Fatalf("nodes=%d", len(nodes))
	}
	for _, node := range nodes {
		if node.Kind != timeline.NodeKindGitCommit || node.ManifestOID != "" {
			t.Fatalf("expected git pointer: %+v", node)
		}
	}
}

func TestImportLocalGitHistoryRecordsMergeSources(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "base.txt", "base", "base")
	runGit(t, root, "checkout", "-b", "feature")
	writeGitFileAndCommit(t, root, "feature.txt", "feature", "feature work")
	featureSHA := strings.TrimSpace(mustGitOutput(t, root, "rev-parse", "HEAD"))
	runGit(t, root, "checkout", "main")
	writeGitFileAndCommit(t, root, "main.txt", "main", "main work")
	runGit(t, root, "merge", "--no-ff", "feature", "-m", "merge feature")
	mergeSHA := strings.TrimSpace(mustGitOutput(t, root, "rev-parse", "HEAD"))

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	if _, err := ImportLocalGitHistory(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	node, err := store.DB.GitNodeByGitSHA(mergeSHA)
	if err != nil {
		t.Fatal(err)
	}
	sources, err := store.DB.MergeSources(node.CommitID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 1 || sources[0] != gitTimelineNodeID(featureSHA) {
		t.Fatalf("merge sources = %v", sources)
	}
}

func TestImportLocalGitHistoryRefsThePointerNodeWhenASnapshotSharesTheSHA(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	out, err := gitOutput(root, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	sha := strings.TrimSpace(out)

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	// A native snapshot taken at the same commit: it has no kind of its own and
	// must never receive the branch ref.
	native := timeline.NodeMeta{
		CommitID: "sha256:native-at-" + sha, Branch: "main", Seq: 1,
		TimestampMs: 500, GitSHA: sha,
	}
	if err := store.DB.RecordNode(native, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := ImportLocalGitHistory(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	refs, err := store.DB.RefsAll()
	if err != nil {
		t.Fatal(err)
	}
	var mainNode string
	for _, ref := range refs {
		if ref.Name == "git/main" {
			mainNode = ref.NodeID
		}
	}
	if want := gitTimelineNodeID(sha); mainNode != want {
		t.Fatalf("git/main points at %q, want %q", mainNode, want)
	}
	pointer, err := store.DB.GitNodeByGitSHA(sha)
	if err != nil || pointer.CommitID != gitTimelineNodeID(sha) {
		t.Fatalf("pointer node = %#v err=%v", pointer, err)
	}
}

func TestCaptureLocalBranchTipUnionDoesNotIncludeOldHistoryOnly(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "old.txt", "gone from tip", "old")
	runGit(t, root, "rm", "old.txt")
	writeGitFileAndCommit(t, root, "new.txt", "tip", "new")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	ref, _, err := CaptureLocalBranchTipUnion(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	man, err := ReadSnapshotManifest(store, ref.ObjectID)
	if err != nil {
		t.Fatal(err)
	}
	paths := map[string]bool{}
	for _, f := range man.Files {
		paths[f.Path] = true
	}
	if !paths["main/new.txt"] {
		t.Fatalf("missing tip file: %+v", man.Files)
	}
	if paths["main/old.txt"] {
		t.Fatalf("history-only file should not be in tip union: %+v", man.Files)
	}
}

func TestMaterializeTimelineRootManifestsFillsOldestCommitOnly(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "root.txt", "origin", "first")
	writeGitFileAndCommit(t, root, "later.txt", "next", "second")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	if _, err := ImportLocalGitHistory(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	n, err := MaterializeTimelineRootManifests(context.Background(), r, store)
	if err != nil || n != 1 {
		t.Fatalf("filled=%d err=%v", n, err)
	}
	again, err := MaterializeTimelineRootManifests(context.Background(), r, store)
	if err != nil || again != 0 {
		t.Fatalf("idempotent filled=%d err=%v", again, err)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	var sawRoot, sawChild bool
	for _, node := range nodes {
		if node.ParentID == "" {
			sawRoot = true
			if node.ManifestOID == "" {
				t.Fatal("root missing manifest")
			}
			man, err := ReadSnapshotManifest(store, node.ManifestOID)
			if err != nil {
				t.Fatal(err)
			}
			paths := map[string]bool{}
			for _, f := range man.Files {
				paths[f.Path] = true
			}
			if !paths["root.txt"] || paths["later.txt"] {
				t.Fatalf("root snapshot should be the first commit only: %+v", man.Files)
			}
			continue
		}
		sawChild = true
		if node.ManifestOID != "" {
			t.Fatalf("child should remain a pointer: %+v", node)
		}
	}
	if !sawRoot || !sawChild {
		t.Fatal("expected root and child")
	}
}
