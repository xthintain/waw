package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

// uploadProject snapshots `dir` `count` times on core and flushes it to xfer.
func uploadProject(t *testing.T, c *core, dir string, xfer timeline.RemoteTransfer, count int) {
	t.Helper()
	ctx := context.Background()
	for i := 0; i < count; i++ {
		if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte(strings.Repeat("v", i+1)), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "commit " + string(rune('a'+i))}); err != nil {
			t.Fatal(err)
		}
	}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	if _, err := c.flushNetdisk(ctx, dir); err != nil {
		t.Fatal(err)
	}
}

// pullTarget prepares an empty second machine already bound to the source's
// project identity.
func pullTarget(t *testing.T, source *core, sourceRoot string, xfer timeline.RemoteTransfer) (*core, string, string) {
	t.Helper()
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	remoteRoot := source.remoteRootOf(*mustRepo(t, source, sourceRoot))
	project, exists, err := bdynd.ReadRemoteProject(context.Background(), xfer, remoteRoot)
	if err != nil || !exists {
		t.Fatalf("remote project missing: %v exists=%v", err, exists)
	}
	if err := c.bindLocal(r, remoteRoot, project.ProjectID, project.Name); err != nil {
		t.Fatal(err)
	}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	return c, dir, remoteRoot
}

func mustRepo(t *testing.T, c *core, root string) *bdynd.Repo {
	t.Helper()
	r, err := c.ensureRepo(root)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func nodesOf(t *testing.T, c *core, root string) []timeline.NodeMeta {
	t.Helper()
	r := mustRepo(t, c, root)
	store, err := c.localStore(*r)
	if err != nil {
		t.Fatal(err)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	return nodes
}

func TestPullRoundTripAndIdempotence(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	sourceDir := t.TempDir()
	source := newTestCore(t)
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	uploadProject(t, source, sourceDir, xfer, 2)

	target, targetDir, _ := pullTarget(t, source, sourceDir, xfer)
	ctx := context.Background()
	report, err := target.netdiskPull(ctx, netdiskPullParams{Root: targetDir})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Branches) != 1 || report.Branches[0].Action != "new" || report.NodesImported != 2 {
		t.Fatalf("report = %+v", report)
	}
	nodes := nodesOf(t, target, targetDir)
	if len(nodes) != 2 {
		t.Fatalf("nodes = %d, want 2", len(nodes))
	}
	messages := map[string]string{}
	for _, node := range nodes {
		messages[node.CommitID] = node.Message
		if node.GitSHA == "" && node.Kind != timeline.NodeKindNative {
			t.Fatalf("node kind lost: %+v", node)
		}
	}
	if len(messages) != 2 {
		t.Fatalf("messages = %v", messages)
	}
	for _, message := range messages {
		if !strings.HasPrefix(message, "commit ") {
			t.Fatalf("message lost: %q", message)
		}
	}

	again, err := target.netdiskPull(ctx, netdiskPullParams{Root: targetDir})
	if err != nil {
		t.Fatal(err)
	}
	if again.Branches[0].Action != "up_to_date" || again.NodesImported != 0 {
		t.Fatalf("second pull = %+v", again)
	}
}

func TestPullDivergedKeepsBothSides(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	sourceDir := t.TempDir()
	source := newTestCore(t)
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	uploadProject(t, source, sourceDir, xfer, 2)

	target, targetDir, _ := pullTarget(t, source, sourceDir, xfer)
	ctx := context.Background()
	if _, err := target.netdiskPull(ctx, netdiskPullParams{Root: targetDir}); err != nil {
		t.Fatal(err)
	}

	// The target commits locally after the pull...
	target.transferFor = nil
	if err := os.WriteFile(filepath.Join(targetDir, "local.txt"), []byte("local work"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := target.snapshotTree(ctx, snapshotParams{Root: targetDir, Message: "local only"}); err != nil {
		t.Fatal(err)
	}
	target.transferFor = func() timeline.RemoteTransfer { return xfer }

	// ...while the source advances and publishes. The snapshot runs without a
	// transfer so no background flush races the explicit one below.
	source.transferFor = nil
	if err := os.WriteFile(filepath.Join(sourceDir, "a.txt"), []byte("source moved on"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := source.snapshotTree(ctx, snapshotParams{Root: sourceDir, Message: "source third"}); err != nil {
		t.Fatal(err)
	}
	source.transferFor = func() timeline.RemoteTransfer { return xfer }
	if _, err := source.flushNetdisk(ctx, sourceDir); err != nil {
		t.Fatal(err)
	}

	report, err := target.netdiskPull(ctx, netdiskPullParams{Root: targetDir})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Branches) != 1 || report.Branches[0].Action != "diverged" || report.Branches[0].KeptAs == "" {
		t.Fatalf("report = %+v", report)
	}
	keptAs := report.Branches[0].KeptAs
	if !strings.HasPrefix(keptAs, "pull/main-") {
		t.Fatalf("keptAs = %q", keptAs)
	}
	r := mustRepo(t, target, targetDir)
	store, err := target.localStore(*r)
	if err != nil {
		t.Fatal(err)
	}
	localTip, err := store.DB.Ref("main")
	if err != nil {
		t.Fatal(err)
	}
	local, err := store.DB.NodeByID(localTip)
	if err != nil {
		t.Fatal(err)
	}
	if local.Message != "local only" {
		t.Fatalf("local branch was moved: %+v", local)
	}
	keptTip, err := store.DB.Ref(keptAs)
	if err != nil {
		t.Fatal(err)
	}
	remoteTip := report.Branches[0].RemoteTip
	if keptTip != remoteTip {
		t.Fatalf("kept tip = %q, want %q", keptTip, remoteTip)
	}
	kept, err := store.DB.NodeByID(keptTip)
	if err != nil || kept.Message != "source third" || kept.Branch != keptAs {
		t.Fatalf("kept node = %+v err=%v", kept, err)
	}
}

func TestPullFallsBackToLegacyBlocks(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	sourceDir := t.TempDir()
	source := newTestCore(t)
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	uploadProject(t, source, sourceDir, xfer, 1)

	// Simulate a repository written before indexes existed.
	for remotePath := range xfer.files {
		if strings.Contains(remotePath, "/timelines/") {
			delete(xfer.files, remotePath)
		}
	}

	target, targetDir, _ := pullTarget(t, source, sourceDir, xfer)
	report, err := target.netdiskPull(context.Background(), netdiskPullParams{Root: targetDir})
	if err != nil {
		t.Fatal(err)
	}
	if report.NodesImported != 1 {
		t.Fatalf("report = %+v", report)
	}
	nodes := nodesOf(t, target, targetDir)
	if len(nodes) != 1 || nodes[0].Message != "commit a" {
		t.Fatalf("nodes = %+v", nodes)
	}
}

func TestPullDryRunDoesNotWrite(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	sourceDir := t.TempDir()
	source := newTestCore(t)
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	uploadProject(t, source, sourceDir, xfer, 1)

	target, targetDir, _ := pullTarget(t, source, sourceDir, xfer)
	report, err := target.netdiskPull(context.Background(), netdiskPullParams{Root: targetDir, DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	if report.Branches[0].Action != "new" || report.NodesImported != 1 {
		t.Fatalf("report = %+v", report)
	}
	if nodes := nodesOf(t, target, targetDir); len(nodes) != 0 {
		t.Fatalf("dry run imported nodes: %+v", nodes)
	}
	r := mustRepo(t, target, targetDir)
	store, err := target.localStore(*r)
	if err != nil {
		t.Fatal(err)
	}
	if tip, _ := store.DB.Ref("main"); tip != "" {
		t.Fatalf("dry run moved ref: %q", tip)
	}
}
