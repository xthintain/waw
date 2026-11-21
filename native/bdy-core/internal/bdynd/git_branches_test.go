package bdynd

import (
	"context"
	"path/filepath"
	"strings"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

func TestGitBranchHookRecordsCreatedBranchesOnly(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustExist(t, filepath.Join(root, ".git", "hooks", "reference-transaction"))
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	seed, err := gitOutput(root, "rev-parse", "main")
	if err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "branch", "feature")
	// A commit only moves an existing ref; it must not look like a new branch.
	writeGitFileAndCommit(t, root, "a.txt", "two", "second")

	events, err := ReadGitBranchEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	var feature int
	for _, ev := range events {
		if ev.Branch == "feature" {
			feature++
			if ev.SHA != seed || ev.TimeMs == 0 {
				t.Fatalf("feature event = %+v, want sha %s", ev, seed)
			}
		}
	}
	if feature != 1 {
		t.Fatalf("feature events = %d in %+v", feature, events)
	}
	if len(events) != 2 {
		// main's first commit creates the unborn branch ref once; nothing else.
		t.Fatalf("event count = %d, want 2: %+v", len(events), events)
	}

	store := newGitTimelineStore(t, r)
	pending, err := PendingGitBranchEvents(r, store)
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 1 || pending[0].Branch != "feature" {
		t.Fatalf("pending = %+v, want only feature", pending)
	}
}

func TestConsumeGitBranchEventsCreatesForkNode(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	first, _ := gitOutput(root, "rev-parse", "HEAD")
	writeGitFileAndCommit(t, root, "a.txt", "two", "second")
	second, _ := gitOutput(root, "rev-parse", "HEAD")

	store := newGitTimelineStore(t, r)
	ctx := context.Background()
	// A native snapshot anchored at the first commit is the nearest anchor for
	// a branch created at the second one.
	anchor := timeline.NodeMeta{
		CommitID: "sha256:anchor", Branch: "main", Seq: 1, Message: "anchor",
		GitSHA: first, FormatVersion: 1, Kind: timeline.NodeKindNative,
	}
	if err := store.AppendNode(ctx, anchor); err != nil {
		t.Fatal(err)
	}
	if _, err := store.FlushNode(ctx, anchor, nil, nil); err != nil {
		t.Fatal(err)
	}

	runGit(t, root, "branch", "later")
	forks, err := ConsumeGitBranchEvents(ctx, r, store)
	if err != nil {
		t.Fatal(err)
	}
	if len(forks) != 1 {
		t.Fatalf("forks = %d, want 1", len(forks))
	}
	node := forks[0]
	if node.CommitID != GitBranchForkNodeID("later", second) {
		t.Fatalf("node id = %q", node.CommitID)
	}
	if node.Branch != "later" || node.GitSHA != second || node.Kind != timeline.NodeKindNative {
		t.Fatalf("unexpected node: %+v", node)
	}
	if node.ParentID != anchor.CommitID {
		t.Fatalf("parent = %q, want nearest native anchor %q", node.ParentID, anchor.CommitID)
	}
	if node.ManifestOID == "" {
		t.Fatalf("fork node should capture the base commit tree: %+v", node)
	}
	if !strings.Contains(node.Message, "later") {
		t.Fatalf("message = %q", node.Message)
	}
	if ref, err := store.DB.Ref("later"); err != nil || ref != node.CommitID {
		t.Fatalf("branch ref = %q, err = %v", ref, err)
	}
	if head, err := store.DB.Ref("HEAD"); err != nil || head != "" {
		t.Fatalf("consuming a fork must not move HEAD: %q, err = %v", head, err)
	}

	again, err := ConsumeGitBranchEvents(ctx, r, store)
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != 0 {
		t.Fatalf("repeat consume = %d, want 0", len(again))
	}
	if pending, err := PendingGitBranchEvents(r, store); err != nil || len(pending) != 0 {
		t.Fatalf("pending after consume = %+v, err = %v", pending, err)
	}
}
