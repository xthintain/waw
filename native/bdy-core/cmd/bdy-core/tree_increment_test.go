package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd"
)

func TestIncrementImportsCommitsAfterAnchor(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	runTreeGit(t, dir, "init", "--initial-branch=main")
	runTreeGit(t, dir, "config", "user.name", "Tree Test")
	runTreeGit(t, dir, "config", "user.email", "tree@example.com")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	runTreeGit(t, dir, "add", "a.txt")
	runTreeGit(t, dir, "commit", "-m", "first")
	firstSHA := bdynd.GitHeadSHA(dir)
	if firstSHA == "" {
		t.Fatal("first commit has no sha")
	}

	c := newTestCore(t)
	ctx := context.Background()
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := c.localStore(*r)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := bdynd.ImportLocalGitHistory(ctx, *r, store); err != nil {
		t.Fatal(err)
	}
	anchor, err := store.DB.NodeByGitSHA(firstSHA)
	if err != nil || anchor.GitSHA == "" {
		t.Fatalf("anchor not imported: %+v %v", anchor, err)
	}
	// The tree init installed bdynd's post-commit hook; this test exercises the
	// explicit increment path, so let the commit reach the timeline only there.
	if err := os.Remove(filepath.Join(dir, ".git", "hooks", "post-commit")); err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}

	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	runTreeGit(t, dir, "add", "a.txt")
	runTreeGit(t, dir, "commit", "-m", "second")

	inc, err := c.incrementTree(ctx, incrementParams{Root: dir, CommitID: anchor.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if inc.Imported != 1 || len(inc.Nodes) != 1 {
		t.Fatalf("increment = %+v", inc)
	}
	child := inc.Nodes[0]
	if child.ParentID != anchor.CommitID || child.Message != "second" || child.Branch != "main" {
		t.Fatalf("child = %+v", child)
	}
	if child.GitSHA == "" || child.GitSHA == firstSHA {
		t.Fatalf("child git sha = %q", child.GitSHA)
	}

	again, err := c.incrementTree(ctx, incrementParams{Root: dir, CommitID: anchor.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if again.Imported != 0 {
		t.Fatalf("increment is not idempotent: %+v", again)
	}

	if _, err := c.incrementTree(ctx, incrementParams{Root: dir, CommitID: "missing"}); err == nil {
		t.Fatal("expected a missing anchor to fail")
	}
}
