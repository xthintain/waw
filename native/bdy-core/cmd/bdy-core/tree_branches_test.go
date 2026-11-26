package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func mustParams(t *testing.T, v interface{}) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestTreeInitSkipsMountAfterFirstRun(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	params, err := json.Marshal(treeInitParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	resp := c.handle(context.Background(), request{ID: "init-1", Method: "tree.init", Params: params})
	if !resp.OK {
		t.Fatalf("first tree.init: %s", resp.Error)
	}
	first, ok := resp.Result.(treeInitResult)
	if !ok {
		t.Fatalf("unexpected result type %#v", resp.Result)
	}
	if first.AlreadyMounted {
		t.Fatal("first mount reported alreadyMounted")
	}
	if !first.BackupOnce || first.Origin == "" {
		t.Fatalf("first mount incomplete: %+v", first)
	}

	resp = c.handle(context.Background(), request{ID: "init-2", Method: "tree.init", Params: params})
	if !resp.OK {
		t.Fatalf("second tree.init: %s", resp.Error)
	}
	second := resp.Result.(treeInitResult)
	if !second.AlreadyMounted {
		t.Fatalf("second mount re-ran: %+v", second)
	}
	if second.Origin != first.Origin || second.Imported != 0 {
		t.Fatalf("second mount changed state: %+v (first %+v)", second, first)
	}
}

func TestBranchForksAreConsumedAndDriveSnapshotParents(t *testing.T) {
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
	runTreeGit(t, dir, "commit", "-m", "seed")

	c := newTestCore(t)
	ctx := context.Background()
	first, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "main snapshot"})
	if err != nil {
		t.Fatal(err)
	}
	if first.Branch != "main" || first.Forked || first.ParentID != "" {
		t.Fatalf("first snapshot = %+v", first)
	}

	runTreeGit(t, dir, "branch", "feature")

	pendingResp := c.handle(context.Background(), request{
		ID: "pending", Method: "tree.branches.pending", Params: mustParams(t, statusParams{Root: dir}),
	})
	if !pendingResp.OK {
		t.Fatalf("tree.branches.pending: %s", pendingResp.Error)
	}
	pending, ok := pendingResp.Result.(branchesPendingResult)
	if !ok || len(pending.Pending) != 1 || pending.Pending[0].Branch != "feature" {
		t.Fatalf("pending = %#v", pendingResp.Result)
	}
	if pending.CurrentBranch != "main" {
		t.Fatalf("current branch = %q", pending.CurrentBranch)
	}

	consumeResp := c.handle(context.Background(), request{
		ID: "consume", Method: "tree.branches.consume", Params: mustParams(t, statusParams{Root: dir}),
	})
	if !consumeResp.OK {
		t.Fatalf("tree.branches.consume: %s", consumeResp.Error)
	}
	consumed, ok := consumeResp.Result.(branchesConsumeResult)
	if !ok || consumed.Consumed != 1 || len(consumed.Forks) != 1 {
		t.Fatalf("consume = %#v", consumeResp.Result)
	}
	fork := consumed.Forks[0]
	if fork.Branch != "feature" || fork.ParentID != first.CommitID {
		t.Fatalf("fork node = %+v, want parent %q", fork, first.CommitID)
	}

	runTreeGit(t, dir, "checkout", "feature")
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	next, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "feature work"})
	if err != nil {
		t.Fatal(err)
	}
	if next.Branch != "feature" {
		t.Fatalf("branch = %q, want feature", next.Branch)
	}
	if next.ParentID != fork.CommitID {
		t.Fatalf("parent = %q, want fork node %q", next.ParentID, fork.CommitID)
	}
	if next.Forked {
		t.Fatalf("a snapshot on the fresh branch must not fork again: %+v", next)
	}
}
