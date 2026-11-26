package main

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestTreeSyncImportsCommitsMadeWithoutTheHook covers the case the hook queue
// cannot see: a tool rewrote .git/hooks/post-commit, so commits kept landing in
// Git while the timeline stayed behind. tree.sync must import them from the
// branch refs, re-arm the hook, and stay a no-op on the second run.
func TestTreeSyncImportsCommitsMadeWithoutTheHook(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	runTreeGit(t, dir, "init", "--initial-branch=main")
	runTreeGit(t, dir, "config", "user.name", "Tree Test")
	runTreeGit(t, dir, "config", "user.email", "tree@example.com")

	c := newTestCore(t)
	ctx := context.Background()
	listParams, err := json.Marshal(statusParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	if resp := c.handle(ctx, request{ID: "init", Method: "tree.list", Params: listParams}); !resp.OK {
		t.Fatalf("initialize tree.list: %s", resp.Error)
	}
	hookPath := filepath.Join(dir, ".git", "hooks", "post-commit")
	if _, err := os.Stat(hookPath); err != nil {
		t.Fatalf("tree.list should arm the post-commit hook: %v", err)
	}
	if err := os.Remove(hookPath); err != nil {
		t.Fatal(err)
	}
	commitTreeFile(t, dir, "one.txt", "one", "external one")
	commitTreeFile(t, dir, "two.txt", "two", "external two")

	syncJSON, err := json.Marshal(syncParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	resp := c.handle(ctx, request{ID: "sync", Method: "tree.sync", Params: syncJSON})
	if !resp.OK {
		t.Fatalf("tree.sync: %s", resp.Error)
	}
	first, ok := resp.Result.(syncResult)
	if !ok || !first.Git || !first.Changed || first.Added != 2 {
		t.Fatalf("unexpected first sync: %#v", resp.Result)
	}
	if _, err := os.Stat(hookPath); err != nil {
		t.Fatalf("tree.sync should re-arm the post-commit hook: %v", err)
	}

	resp = c.handle(ctx, request{ID: "sync2", Method: "tree.sync", Params: syncJSON})
	if !resp.OK {
		t.Fatalf("second tree.sync: %s", resp.Error)
	}
	second, ok := resp.Result.(syncResult)
	if !ok || second.Changed || second.Added != 0 || second.HookError != "" {
		t.Fatalf("second sync must be a no-op: %#v", resp.Result)
	}

	resp = c.handle(ctx, request{ID: "list", Method: "tree.list", Params: listParams})
	if !resp.OK {
		t.Fatalf("tree.list: %s", resp.Error)
	}
	list, ok := resp.Result.(listResult)
	if !ok || len(list.Nodes) != 2 {
		t.Fatalf("unexpected tree.list result: %#v", resp.Result)
	}
	bySHA := map[string]nodeInfo{}
	for _, node := range list.Nodes {
		bySHA[node.GitSHA] = node
	}
	one, two := bySHA[treeGitRev(t, dir, "HEAD^")], bySHA[treeGitRev(t, dir, "HEAD")]
	if one.CommitID == "" || two.CommitID == "" {
		t.Fatalf("missing Git nodes: %#v", list.Nodes)
	}
	if two.ParentID != one.CommitID || two.Message != "external two" || one.Message != "external one" {
		t.Fatalf("parent chain not mirrored: %+v -> %+v", one, two)
	}
}

func commitTreeFile(t *testing.T, root, path, content, message string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(root, path), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	runTreeGit(t, root, "add", path)
	runTreeGit(t, root, "commit", "-m", message)
}

func treeGitRev(t *testing.T, root, rev string) string {
	t.Helper()
	cmd := exec.Command("git", "rev-parse", rev)
	cmd.Dir = root
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git rev-parse %s: %v", rev, err)
	}
	return strings.TrimSpace(string(out))
}
