package bdynd

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitInstallsPostCommitHookAndRecordsCommit(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")

	original := filepath.Join(root, ".git", "hooks", "post-commit")
	if err := os.WriteFile(original, []byte("#!/bin/sh\necho original >> .git/original-hook-ran\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(root, ".git", "hooks", "post-commit.bdynd-original")
	mustExist(t, backup)
	hook, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(hook), "bdynd git event hook") {
		t.Fatalf("hook was not replaced: %s", hook)
	}

	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", "a.txt")
	runGit(t, root, "commit", "-m", "first")

	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || len(events[0].SHA) != 40 || events[0].Branch != "main" {
		t.Fatalf("unexpected events: %+v", events)
	}
	mustExist(t, filepath.Join(root, ".git", "original-hook-ran"))
}

// A tool that installs its own post-commit after bdynd's (this repository's
// auto-push hook does) must not lose either hook: repair keeps the newer hook
// as another .bdynd-original sibling, and the wrapper runs every sibling.
func TestReinstallPreservesEachForeignHookVersion(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")

	hookPath := filepath.Join(root, ".git", "hooks", "post-commit")
	if err := os.WriteFile(hookPath, []byte("#!/bin/sh\necho a >> .git/hook-a-ran\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustExist(t, hookPath+".bdynd-original")

	later := []byte("#!/bin/sh\necho b >> .git/hook-b-ran\n")
	if err := os.WriteFile(hookPath, later, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := InstallGitHooks(root, r); err != nil {
		t.Fatal(err)
	}
	backup := hookPath + ".bdynd-original-2"
	mustExist(t, backup)
	saved, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if string(saved) != string(later) {
		t.Fatalf("newer hook not preserved: %s", saved)
	}

	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", "a.txt")
	runGit(t, root, "commit", "-m", "first")

	mustExist(t, filepath.Join(root, ".git", "hook-a-ran"))
	mustExist(t, filepath.Join(root, ".git", "hook-b-ran"))
	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 {
		t.Fatalf("unexpected events: %+v", events)
	}
}

// A merge commit has two parents; the hook must record both so the node can
// carry a merge edge, and the consumer must map them onto existing nodes.
func TestPostCommitHookRecordsEveryMergeParent(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "base.txt", "base", "base")

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "checkout", "-b", "feature")
	writeGitFileAndCommit(t, root, "feature.txt", "feature", "feature work")
	featureSHA := strings.TrimSpace(mustGitOutput(t, root, "rev-parse", "HEAD"))
	runGit(t, root, "checkout", "main")
	writeGitFileAndCommit(t, root, "main.txt", "main", "main work")
	// `git merge` runs post-merge, not post-commit; commit the merge explicitly
	// so the hook records it, as a user resolving a merge would.
	runGit(t, root, "merge", "--no-ff", "--no-commit", "feature")
	runGit(t, root, "commit", "-m", "merge feature")
	mergeSHA := strings.TrimSpace(mustGitOutput(t, root, "rev-parse", "HEAD"))

	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	var mergeEvent *GitCommitEvent
	for i := range events {
		if events[i].SHA == mergeSHA {
			mergeEvent = &events[i]
		}
	}
	if mergeEvent == nil {
		t.Fatalf("merge commit missing from events: %+v", events)
	}
	if got := len(mergeEvent.ParentSHAs()); got != 2 {
		t.Fatalf("merge parents=%d want 2: %+v", got, mergeEvent)
	}

	store := newGitTimelineStore(t, r)
	if _, err := ConsumeGitCommitEvents(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	node, err := store.DB.GitNodeByGitSHA(mergeSHA)
	if err != nil {
		t.Fatal(err)
	}
	if node.CommitID == "" {
		t.Fatal("merge node was not created")
	}
	sources, err := store.DB.MergeSources(node.CommitID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 1 || sources[0] != gitTimelineNodeID(featureSHA) {
		t.Fatalf("merge sources = %v", sources)
	}
	if node.GitParentSHA != mergeEvent.ParentSHAs()[0] {
		t.Fatalf("primary parent = %q", node.GitParentSHA)
	}
}

func TestConsumeGitCommitEventsLeavesAHalfWrittenLineForLater(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	store := newGitTimelineStore(t, r)
	if nodes, err := ConsumeGitCommitEvents(context.Background(), r, store); err != nil || len(nodes) != 1 {
		t.Fatalf("first consume nodes=%d err=%v", len(nodes), err)
	}

	const sha = "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
	appendRaw := func(text string) {
		t.Helper()
		f, err := os.OpenFile(r.GitEventsPath(), os.O_APPEND|os.O_WRONLY, 0o644)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := f.WriteString(text); err != nil {
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
	}
	appendRaw(sha + "\t\tmain\t1")
	if nodes, err := ConsumeGitCommitEvents(context.Background(), r, store); err != nil || len(nodes) != 0 {
		t.Fatalf("half line must not be consumed: nodes=%d err=%v", len(nodes), err)
	}
	appendRaw("\n")
	nodes, err := ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil || len(nodes) != 1 {
		t.Fatalf("completed line nodes=%d err=%v", len(nodes), err)
	}
	if nodes[0].CommitID != gitTimelineNodeID(sha) {
		t.Fatalf("node = %+v", nodes[0])
	}
}

func TestConsumeGitCommitEventsSkipsMalformedLinesAndAdvances(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.GitEventsPath(), []byte("garbage\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	nodes, err := ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil || len(nodes) != 0 {
		t.Fatalf("malformed line nodes=%d err=%v", len(nodes), err)
	}
	info, err := os.Stat(r.GitEventsPath())
	if err != nil {
		t.Fatal(err)
	}
	if offset := readGitEventsOffset(r); offset != info.Size() {
		t.Fatalf("offset=%d want %d", offset, info.Size())
	}
}

func TestConsumeGitCommitEventsReplaysWhenTheOffsetIsPastTheEnd(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	store := newGitTimelineStore(t, r)
	if _, err := ConsumeGitCommitEvents(context.Background(), r, store); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(r.GitEventsOffsetPath(), []byte("999999"), 0o644); err != nil {
		t.Fatal(err)
	}
	nodes, err := ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil || len(nodes) != 1 {
		t.Fatalf("replayed nodes=%d err=%v", len(nodes), err)
	}
	info, err := os.Stat(r.GitEventsPath())
	if err != nil {
		t.Fatal(err)
	}
	if offset := readGitEventsOffset(r); offset != info.Size() {
		t.Fatalf("offset=%d want %d", offset, info.Size())
	}
	count, err := store.DB.NodeCount()
	if err != nil || count != 1 {
		t.Fatalf("node count=%d err=%v", count, err)
	}
}

func mustGitOutput(t *testing.T, root string, args ...string) string {
	t.Helper()
	out, err := gitOutput(root, args...)
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	return out
}

func runGit(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}
