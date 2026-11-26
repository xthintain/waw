package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTreeFile(t *testing.T, dir, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readTreeFile(t *testing.T, dir, name string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestMergePlanAndApplyCombinesDivergedNodes(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	writeTreeFile(t, dir, "a.txt", "line1\nline2\nline3\n")
	writeTreeFile(t, dir, "b.txt", "base\n")

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}

	writeTreeFile(t, dir, "a.txt", "line1\nours\nline3\n")
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}

	writeTreeFile(t, dir, "a.txt", "line1\nline2\nline3\n")
	writeTreeFile(t, dir, "b.txt", "theirs\n")
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if !theirs.Forked {
		t.Fatalf("expected a fork node, got %+v", theirs)
	}

	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}
	plan, err := c.mergePlan(ctx, mergePlanParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Relation != "diverged" || plan.BaseID != base.CommitID {
		t.Fatalf("relation=%q base=%q", plan.Relation, plan.BaseID)
	}
	if plan.Conflicts != 0 {
		t.Fatalf("unexpected conflicts: %+v", plan.Files)
	}
	if len(plan.Files) != 1 || plan.Files[0].Path != "b.txt" {
		t.Fatalf("files = %+v", plan.Files)
	}

	applied, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if !applied.Applied || applied.CommitID == "" {
		t.Fatalf("merge not applied: %+v", applied)
	}
	if got := readTreeFile(t, dir, "a.txt"); !strings.Contains(got, "ours") {
		t.Fatalf("a.txt = %q", got)
	}
	if got := readTreeFile(t, dir, "b.txt"); got != "theirs\n" {
		t.Fatalf("b.txt = %q", got)
	}
	if applied.ParentID != ours.CommitID {
		t.Fatalf("merge parent = %q, want %q", applied.ParentID, ours.CommitID)
	}

	list, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	var mergeNode *nodeInfo
	for i := range list.Nodes {
		if list.Nodes[i].CommitID == applied.CommitID {
			mergeNode = &list.Nodes[i]
		}
	}
	if mergeNode == nil || len(mergeNode.MergeSources) != 1 || mergeNode.MergeSources[0] != theirs.CommitID {
		t.Fatalf("merge sources not listed: %+v", mergeNode)
	}
}

func TestMergeConflictsGateApplyAndMarkersDoNotCreateNode(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	writeTreeFile(t, dir, "conflict.txt", "top\nmid\nbottom\n")

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "conflict.txt", "top\nours\nbottom\n")
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "conflict.txt", "top\ntheirs\nbottom\n")
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}

	plan, err := c.mergePlan(ctx, mergePlanParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Conflicts != 1 || plan.Files[0].Conflict != "content" {
		t.Fatalf("plan = %+v", plan)
	}
	before, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	aborted, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if aborted.Applied || aborted.Conflicts != 1 {
		t.Fatalf("conflict merge applied: %+v", aborted)
	}
	if got := readTreeFile(t, dir, "conflict.txt"); !strings.Contains(got, "ours") {
		t.Fatalf("abort modified the worktree: %q", got)
	}
	markers, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID, ConflictPolicy: "markers"})
	if err != nil {
		t.Fatal(err)
	}
	if markers.Applied || !markers.Markers {
		t.Fatalf("markers result = %+v", markers)
	}
	if got := readTreeFile(t, dir, "conflict.txt"); !strings.Contains(got, "<<<<<<<") {
		t.Fatalf("markers missing: %q", got)
	}
	after, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Nodes) != len(before.Nodes) {
		t.Fatalf("markers created a node: %d -> %d", len(before.Nodes), len(after.Nodes))
	}
}

func TestMergeMarkersKeepOursOnBinaryConflict(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	path := filepath.Join(dir, "blob.bin")
	if err := os.WriteFile(path, []byte{0, 1, 2}, 0o644); err != nil {
		t.Fatal(err)
	}

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}
	oursBytes := []byte{0, 1, 3}
	if err := os.WriteFile(path, oursBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte{0, 1, 4}, 0o644); err != nil {
		t.Fatal(err)
	}
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}

	plan, err := c.mergePlan(ctx, mergePlanParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Conflicts != 1 || len(plan.Files) != 1 || plan.Files[0].Conflict != "binary" {
		t.Fatalf("plan = %+v", plan)
	}
	before, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	markers, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID, ConflictPolicy: "markers"})
	if err != nil {
		t.Fatal(err)
	}
	if markers.Applied || !markers.Markers {
		t.Fatalf("markers result = %+v", markers)
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("markers deleted the ours-side binary: %v", err)
	}
	if !bytes.Equal(got, oursBytes) {
		t.Fatalf("binary worktree file = %v, want %v", got, oursBytes)
	}
	after, err := c.listNodes(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(after.Nodes) != len(before.Nodes) {
		t.Fatalf("markers created a node: %d -> %d", len(before.Nodes), len(after.Nodes))
	}
}

func TestMergeMarkersKeepOursWhenTheirsDeletedModifiedFile(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	writeTreeFile(t, dir, "x.txt", "base\n")
	writeTreeFile(t, dir, "anchor.txt", "anchor\n")

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "x.txt", "ours\n")
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "x.txt")); err != nil {
		t.Fatal(err)
	}
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}

	plan, err := c.mergePlan(ctx, mergePlanParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Conflicts != 1 || len(plan.Files) != 1 || plan.Files[0].Conflict != "delete_modify" {
		t.Fatalf("plan = %+v", plan)
	}
	markers, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID, ConflictPolicy: "markers"})
	if err != nil {
		t.Fatal(err)
	}
	if markers.Applied || !markers.Markers {
		t.Fatalf("markers result = %+v", markers)
	}
	if got := readTreeFile(t, dir, "x.txt"); got != "ours\n" {
		t.Fatalf("markers deleted the ours-side file: %q", got)
	}
}

func TestMergeMarkersStillRemoveResolvedDeletion(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	writeTreeFile(t, dir, "a.txt", "base\n")
	writeTreeFile(t, dir, "keep.txt", "keep\n")

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "a.txt", "ours\n")
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(dir, "keep.txt")); err != nil {
		t.Fatal(err)
	}
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}

	plan, err := c.mergePlan(ctx, mergePlanParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if plan.Conflicts != 0 {
		t.Fatalf("plan = %+v", plan)
	}
	markers, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID, ConflictPolicy: "markers"})
	if err != nil {
		t.Fatal(err)
	}
	if !markers.Markers {
		t.Fatalf("markers result = %+v", markers)
	}
	if _, err := os.Stat(filepath.Join(dir, "keep.txt")); !os.IsNotExist(err) {
		t.Fatalf("resolved deletion was not applied: %v", err)
	}
	if got := readTreeFile(t, dir, "a.txt"); got != "ours\n" {
		t.Fatalf("a.txt = %q", got)
	}
}

func TestMergeRefusesUnsnapshottedWorktreeEdits(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	writeTreeFile(t, dir, "a.txt", "base\n")

	c := newTestCore(t)
	ctx := context.Background()
	base, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "base"})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "a.txt", "ours\n")
	ours, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "ours", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "a.txt", "base\n")
	writeTreeFile(t, dir, "b.txt", "theirs\n")
	theirs, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "theirs", ParentID: base.CommitID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.switchNode(ctx, switchParams{Root: dir, CommitID: ours.CommitID}); err != nil {
		t.Fatal(err)
	}
	writeTreeFile(t, dir, "scratch.txt", "unsaved\n")
	if _, err := c.mergeApply(ctx, mergeApplyParams{Root: dir, Ours: ours.CommitID, Theirs: theirs.CommitID}); err == nil || !strings.Contains(err.Error(), "未快照") {
		t.Fatalf("expected dirty worktree refusal, got %v", err)
	}
}
