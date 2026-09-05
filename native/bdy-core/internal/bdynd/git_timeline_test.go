package bdynd

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestConsumeGitCommitEventsCreatesIdempotentTimelineNodes(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	writeGitFileAndCommit(t, root, "a.txt", "two", "second")
	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 2 {
		t.Fatalf("event count = %d, want 2", len(events))
	}

	store := newGitTimelineStore(t, r)
	consumed, err := ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if consumed != 2 {
		t.Fatalf("consumed = %d, want 2", consumed)
	}
	first, err := store.DB.NodeByGitSHA(events[0].SHA)
	if err != nil {
		t.Fatal(err)
	}
	second, err := store.DB.NodeByGitSHA(events[1].SHA)
	if err != nil {
		t.Fatal(err)
	}
	if first.CommitID != gitTimelineNodeID(events[0].SHA) || first.GitParentSHA != events[0].ParentSHA {
		t.Fatalf("unexpected first node: %+v", first)
	}
	if second.ParentID != first.CommitID || second.GitParentSHA != events[0].SHA {
		t.Fatalf("unexpected second node: %+v; first=%+v", second, first)
	}
	if second.Author != "Test User" || second.Message != "second" || second.FormatVersion != gitTimelineFormatVersion {
		t.Fatalf("unexpected second metadata: %+v", second)
	}
	if blockID, err := store.DB.NodeBlockID(second.CommitID); err != nil || blockID == "" {
		t.Fatalf("second node block = %q, err = %v", blockID, err)
	}

	consumed, err = ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if consumed != 0 {
		t.Fatalf("repeat consumed = %d, want 0", consumed)
	}
	count, err := store.DB.NodeCount()
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("node count = %d, want 2", count)
	}
}

func TestConsumeGitCommitEventsCapturesCommittedTreeNotLaterWorktree(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	writeGitFileAndCommit(t, root, "a.txt", "committed", "anchored")
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("later uncommitted change"), 0o644); err != nil {
		t.Fatal(err)
	}

	store := newGitTimelineStore(t, r)
	if _, err := ConsumeGitCommitEvents(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	events, err := ReadGitCommitEvents(r)
	if err != nil || len(events) != 1 {
		t.Fatalf("events=%+v err=%v", events, err)
	}
	node, err := store.DB.NodeByGitSHA(events[0].SHA)
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := ReadSnapshotManifest(store, node.ManifestOID)
	if err != nil || len(manifest.Files) != 1 {
		t.Fatalf("manifest=%+v err=%v", manifest, err)
	}
	payload, err := store.ReadContentObject(manifest.Files[0].OID)
	if err != nil || string(payload) != "committed" {
		t.Fatalf("manifest payload=%q err=%v", payload, err)
	}
}

func newGitTimelineStore(t *testing.T, r Repo) *timeline.Store {
	t.Helper()
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	store, err := timeline.NewStore(filepath.Join(r.Dir, "timeline", "index.sqlite"), layout, timeline.RemoteLayout{}, nil, timeline.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}
	return store
}

func writeGitFileAndCommit(t *testing.T, root, path, content, message string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, path), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", path)
	runGit(t, root, "commit", "-m", message)
}
