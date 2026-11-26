package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

func verifyFixture(t *testing.T) (*core, string, *listingXfer) {
	t.Helper()
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	if _, err := c.snapshotTree(context.Background(), snapshotParams{Root: dir, Message: "first"}); err != nil {
		t.Fatal(err)
	}
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	if _, err := c.flushNetdisk(context.Background(), dir); err != nil {
		t.Fatal(err)
	}
	return c, dir, xfer
}

func TestVerifyReportsSyncedAndAhead(t *testing.T) {
	c, dir, xfer := verifyFixture(t)
	ctx := context.Background()

	report, err := c.netdiskVerify(ctx, netdiskVerifyParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Branches) != 1 || report.Branches[0].State != "synced" || report.Synced != 1 {
		t.Fatalf("report = %+v", report)
	}
	if !report.Bound || report.ProjectID == "" {
		t.Fatalf("binding missing: %+v", report)
	}

	// A local snapshot that has not been flushed makes the local side ahead.
	c.transferFor = nil
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "second"}); err != nil {
		t.Fatal(err)
	}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	report, err = c.netdiskVerify(ctx, netdiskVerifyParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	if report.Ahead != 1 || report.Branches[0].State != "ahead" || report.Pending != 1 {
		t.Fatalf("ahead report = %+v", report)
	}
}

func TestVerifyReportsRemoteOnlyBranch(t *testing.T) {
	c, dir, xfer := verifyFixture(t)
	remoteRoot := timeline.NewRemoteLayout(timeline.AppRepoRoot(filepath.Base(dir)))
	data, err := timeline.MarshalBranchList(timeline.BranchListIndex{
		ProjectID: "x",
		Branches: []timeline.BranchListEntry{
			{Ref: "main", Branch: "main", Tip: "sha256:any", NodeCount: 1},
			{Ref: "git/feature", Branch: "feature", Tip: "git:abc", NodeCount: 1},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	xfer.files[remoteRoot.BranchesListPath()] = data
	report, err := c.netdiskVerify(context.Background(), netdiskVerifyParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	// main's remote tip is not the local tip, and feature does not exist here.
	found := false
	for _, branch := range report.Branches {
		if branch.Ref == "git/feature" && branch.State == "remote_only" {
			found = true
		}
	}
	if !found || report.RemoteOnly != 1 {
		t.Fatalf("report = %+v", report)
	}
}

type failingXfer struct {
	memXfer
	fail bool
}

func (m *failingXfer) UploadFile(ctx context.Context, localPath, remotePath string) error {
	// Fail the payload upload, not the project identity: the queue only gets an
	// item once the identity step has succeeded.
	if m.fail && strings.Contains(remotePath, "/archives/") {
		return os.ErrPermission
	}
	return m.memXfer.UploadFile(ctx, localPath, remotePath)
}

func TestRetrySchedulerFlushesDueItems(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := newTestCore(t)
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "first"}); err != nil {
		t.Fatal(err)
	}
	failing := &failingXfer{memXfer: memXfer{files: map[string][]byte{}}, fail: true}
	c.transferFor = func() timeline.RemoteTransfer { return failing }
	if _, err := c.flushNetdisk(ctx, dir); err != nil {
		t.Fatal(err)
	}

	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := c.localStore(*r)
	if err != nil {
		t.Fatal(err)
	}
	wait, err := store.LoadSyncWait()
	if err != nil {
		t.Fatal(err)
	}
	if len(wait.Pending) != 1 || wait.Pending[0].NextRetryMs == 0 {
		t.Fatalf("pending = %+v", wait.Pending)
	}
	// The retry loop only flushes items whose backoff elapsed; make this one due
	// instead of sleeping for retryDelay.
	item := wait.Pending[0]
	item.NextRetryMs = time.Now().Add(-time.Second).UnixMilli()
	if err := store.EnqueuePending(item, timeline.WaitUploadError, "", c.remoteRootOf(*r)); err != nil {
		t.Fatal(err)
	}

	good := &listingXfer{memXfer{files: map[string][]byte{}}}
	c.transferFor = func() timeline.RemoteTransfer { return good }
	c.retryDueFlushes(ctx)

	final, err := store.LoadSyncWait()
	if err != nil {
		t.Fatal(err)
	}
	if len(final.Pending) != 0 {
		t.Fatalf("pending after retry = %+v", final.Pending)
	}
	remoteRoot := timeline.NewRemoteLayout(c.remoteRootOf(*r))
	if _, ok := good.files[remoteRoot.ProjectPath()]; !ok {
		t.Fatal("retry did not publish the project identity")
	}
	if _, ok := good.files[remoteRoot.RefPath("main")]; !ok {
		t.Fatal("retry did not publish the branch ref")
	}
}

func TestRetryIntervalFromEnv(t *testing.T) {
	t.Setenv("BDY_SYNC_RETRY_MS", "")
	if got := retryIntervalFromEnv(); got != 30*time.Second {
		t.Fatalf("default = %v", got)
	}
	t.Setenv("BDY_SYNC_RETRY_MS", "0")
	if got := retryIntervalFromEnv(); got != 0 {
		t.Fatalf("disabled = %v", got)
	}
	t.Setenv("BDY_SYNC_RETRY_MS", "1500")
	if got := retryIntervalFromEnv(); got != 1500*time.Millisecond {
		t.Fatalf("custom = %v", got)
	}
}
