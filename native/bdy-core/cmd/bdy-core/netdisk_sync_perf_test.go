package main

import (
	"context"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"baiduyunStorage/internal/bdynd/timeline"
)

type countingXfer struct {
	mu           sync.Mutex
	files        map[string][]byte
	dirs         map[string]bool
	enforceDirs  bool
	uploadCounts map[string]int
	mkdirCount   int
	existsCount  int
	downCount    int
	uploadDelay  time.Duration
	inFlight     int
	maxInFlight  int
	failOncePath string
	failedOnce   bool
}

func newCountingXfer() *countingXfer {
	return &countingXfer{
		files:        map[string][]byte{},
		dirs:         map[string]bool{},
		uploadCounts: map[string]int{},
	}
}

func (x *countingXfer) UploadFile(ctx context.Context, localPath, remotePath string) error {
	x.mu.Lock()
	x.inFlight++
	if x.inFlight > x.maxInFlight {
		x.maxInFlight = x.inFlight
	}
	delay := x.uploadDelay
	enforce := x.enforceDirs
	dirOK := x.dirs[path.Dir(remotePath)]
	shouldFail := x.failOncePath != "" && remotePath == x.failOncePath && !x.failedOnce
	if shouldFail {
		x.failedOnce = true
	}
	x.mu.Unlock()

	defer func() {
		x.mu.Lock()
		x.inFlight--
		x.mu.Unlock()
	}()

	if delay > 0 {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
	}
	if enforce && !dirOK {
		return fmt.Errorf("upload %s: parent directory does not exist", remotePath)
	}
	if shouldFail {
		return fmt.Errorf("injected transient upload error")
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	x.mu.Lock()
	x.files[remotePath] = data
	x.uploadCounts[remotePath]++
	x.mu.Unlock()
	return nil
}

func (x *countingXfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	x.mu.Lock()
	x.downCount++
	data, ok := x.files[remotePath]
	x.mu.Unlock()
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}

func (x *countingXfer) Exists(_ context.Context, remotePath string) (bool, error) {
	x.mu.Lock()
	x.existsCount++
	_, ok := x.files[remotePath]
	x.mu.Unlock()
	return ok, nil
}

func (x *countingXfer) ListFiles(_ context.Context, _ string) ([]string, error) {
	x.mu.Lock()
	defer x.mu.Unlock()
	out := make([]string, 0, len(x.files))
	for p := range x.files {
		out = append(out, p)
	}
	return out, nil
}

func (x *countingXfer) DeleteFiles(_ context.Context, _ []string) error { return nil }

func (x *countingXfer) Mkdir(_ context.Context, remotePath string) error {
	x.mu.Lock()
	x.mkdirCount++
	x.dirs[remotePath] = true
	x.mu.Unlock()
	return nil
}

func (x *countingXfer) objectUploads(remoteRoot string) int {
	x.mu.Lock()
	defer x.mu.Unlock()
	prefix := remoteRoot + "/objects/"
	total := 0
	for p, n := range x.uploadCounts {
		if strings.HasPrefix(p, prefix) {
			total += n
		}
	}
	return total
}

func TestIncrementalSnapshotSkipsAlreadySyncedObjects(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	for i := 0; i < 30; i++ {
		name := fmt.Sprintf("file-%02d.txt", i)
		if err := os.WriteFile(filepath.Join(dir, name), []byte(fmt.Sprintf("content-%02d", i)), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := newTestCore(t)
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "snap-1"}); err != nil {
		t.Fatal(err)
	}
	xfer := newCountingXfer()
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	first, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if first["synced"].(int) != 1 || first["pending"].(int) != 0 {
		t.Fatalf("first flush = %+v", first)
	}

	repo, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	remoteRoot := c.remoteRootOf(*repo)
	firstObjUploads := xfer.objectUploads(remoteRoot)
	// 30 files + 1 manifest + 1 conversation = 32 unique objects.
	if firstObjUploads != 32 {
		t.Fatalf("first object uploads = %d, want 32", firstObjUploads)
	}
	xfer.mu.Lock()
	mkdirAfterFirst := xfer.mkdirCount
	downAfterFirst := xfer.downCount
	existsAfterFirst := xfer.existsCount
	xfer.mu.Unlock()

	// Modify only one file, keep the other 29 identical, and snapshot again.
	if err := os.WriteFile(filepath.Join(dir, "file-00.txt"), []byte("content-00-v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	// Disconnect transfer during snapshot so flush runs deterministically below.
	c.transferFor = nil
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "snap-2"}); err != nil {
		t.Fatal(err)
	}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	second, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if second["synced"].(int) != 1 || second["pending"].(int) != 0 {
		t.Fatalf("second flush = %+v", second)
	}

	secondObjDelta := xfer.objectUploads(remoteRoot) - firstObjUploads
	// Only the 1 modified file + 1 new manifest should upload (conversation JSON is unchanged).
	if secondObjDelta != 2 {
		t.Fatalf("incremental object uploads = %d, want 2 (1 changed file + 1 new manifest)", secondObjDelta)
	}
	xfer.mu.Lock()
	mkdirDelta := xfer.mkdirCount - mkdirAfterFirst
	downDelta := xfer.downCount - downAfterFirst
	existsDelta := xfer.existsCount - existsAfterFirst
	xfer.mu.Unlock()
	if mkdirDelta != 0 {
		t.Fatalf("expected layout cache hit with 0 Mkdir calls, got %d", mkdirDelta)
	}
	if downDelta != 0 {
		t.Fatalf("expected project cache hit with 0 DownloadFile calls, got %d", downDelta)
	}
	if existsDelta != 0 {
		t.Fatalf("expected 0 Exists calls during incremental flush, got %d", existsDelta)
	}
}

func TestPartialObjectUploadFailureResumesWithoutReuploadingSucceeded(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	t.Setenv("BDY_SYNC_CONCURRENCY", "1")
	dir := t.TempDir()
	for i := 0; i < 8; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("f-%d.txt", i)), []byte(fmt.Sprintf("payload-%d", i)), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := newTestCore(t)
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "snap-resume"}); err != nil {
		t.Fatal(err)
	}
	repo, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	store, err := c.localStore(*repo)
	if err != nil {
		t.Fatal(err)
	}
	wait, err := store.LoadSyncWait()
	if err != nil || len(wait.Pending) != 1 || len(wait.Pending[0].ObjectIDs) < 6 {
		t.Fatalf("unexpected pending queue: %+v err=%v", wait, err)
	}
	failOID := wait.Pending[0].ObjectIDs[5]

	xfer := newCountingXfer()
	xfer.failOncePath = store.Remote.ObjectPath(failOID)
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	first, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if first["synced"].(int) != 0 || first["pending"].(int) != 1 {
		t.Fatalf("first flush should retry: %+v", first)
	}

	// Retry: the 5 objects that already succeeded must NOT be uploaded again.
	second, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if second["synced"].(int) != 1 || second["pending"].(int) != 0 {
		t.Fatalf("second flush should succeed: %+v", second)
	}

	xfer.mu.Lock()
	defer xfer.mu.Unlock()
	for _, oid := range wait.Pending[0].ObjectIDs {
		p := store.Remote.ObjectPath(oid)
		if got := xfer.uploadCounts[p]; got != 1 {
			t.Fatalf("object %s uploaded %d times, want exactly 1", oid, got)
		}
	}
}

func TestConcurrentObjectUploadsOverlapInTime(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	t.Setenv("BDY_SYNC_CONCURRENCY", "4")
	dir := t.TempDir()
	for i := 0; i < 12; i++ {
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("p-%02d.txt", i)), []byte(fmt.Sprintf("val-%02d", i)), 0o644); err != nil {
			t.Fatal(err)
		}
	}

	c := newTestCore(t)
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "parallel"}); err != nil {
		t.Fatal(err)
	}
	xfer := newCountingXfer()
	xfer.uploadDelay = 25 * time.Millisecond
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	res, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if res["synced"].(int) != 1 || res["pending"].(int) != 0 {
		t.Fatalf("flush = %+v", res)
	}
	xfer.mu.Lock()
	maxInFlight := xfer.maxInFlight
	xfer.mu.Unlock()
	if maxInFlight < 2 {
		t.Fatalf("maxInFlight = %d, expected concurrent uploads (>=2)", maxInFlight)
	}
}

func TestSameBranchBatchCoalescesMetadataPublishes(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	ctx := context.Background()

	var lastSnap snapshotResult
	for i := 1; i <= 3; i++ {
		if err := os.WriteFile(filepath.Join(dir, "work.txt"), []byte(fmt.Sprintf("rev-%d", i)), 0o644); err != nil {
			t.Fatal(err)
		}
		var err error
		lastSnap, err = c.snapshotTree(ctx, snapshotParams{Root: dir, Message: fmt.Sprintf("snap-%d", i)})
		if err != nil {
			t.Fatal(err)
		}
	}

	xfer := newCountingXfer()
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	res, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if res["synced"].(int) != 3 || res["pending"].(int) != 0 {
		t.Fatalf("flush = %+v", res)
	}

	repo, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	layout := timeline.NewRemoteLayout(c.remoteRootOf(*repo))
	xfer.mu.Lock()
	defer xfer.mu.Unlock()
	for _, metaPath := range []string{
		layout.TimelinePath(lastSnap.Branch),
		layout.BranchesListPath(),
		layout.RefPath(lastSnap.Branch),
		layout.RefPath("HEAD"),
	} {
		if got := xfer.uploadCounts[metaPath]; got != 1 {
			t.Fatalf("metadata %s uploaded %d times for 3 same-branch snapshots, want 1", metaPath, got)
		}
	}
	ref, err := timeline.ParseRefFile(xfer.files[layout.RefPath(lastSnap.Branch)])
	if err != nil {
		t.Fatal(err)
	}
	if ref.NodeID != lastSnap.CommitID {
		t.Fatalf("published branch tip = %s, want %s", ref.NodeID, lastSnap.CommitID)
	}
}

func TestLayoutCacheInvalidatesOnMissingDirectory(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}

	c := newTestCore(t)
	ctx := context.Background()
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "s1"}); err != nil {
		t.Fatal(err)
	}
	xfer := newCountingXfer()
	xfer.enforceDirs = true
	// Objects live under objects/sha256/<ab>/; pre-populate a relaxed check by
	// testing block upload under archives/ where dirEnforcing applies strictly.
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	// Disable enforceDirs for the initial warm-up (objects/<ab> is auto-created by Baidu),
	// then turn it on for archives/ to simulate a vanished remote directory.
	xfer.enforceDirs = false
	if _, err := c.flushNetdisk(ctx, dir); err != nil {
		t.Fatal(err)
	}
	xfer.mu.Lock()
	mkdirBefore := xfer.mkdirCount
	xfer.dirs = map[string]bool{}
	xfer.enforceDirs = true
	xfer.mu.Unlock()

	if err := os.WriteFile(filepath.Join(dir, "a.txt"), []byte("v2"), 0o644); err != nil {
		t.Fatal(err)
	}
	c.transferFor = nil
	if _, err := c.snapshotTree(ctx, snapshotParams{Root: dir, Message: "s2"}); err != nil {
		t.Fatal(err)
	}
	c.transferFor = func() timeline.RemoteTransfer { return xfer }

	// First flush fails because archives/ disappeared, which must invalidate the layout cache.
	first, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if first["pending"].(int) != 1 {
		t.Fatalf("expected failure when remote dir vanished: %+v", first)
	}

	// Next retry must recreate the layout (mkdirCount increases) and succeed.
	xfer.mu.Lock()
	xfer.enforceDirs = false
	xfer.mu.Unlock()
	second, err := c.flushNetdisk(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	if second["synced"].(int) != 1 || second["pending"].(int) != 0 {
		t.Fatalf("retry after layout invalidation failed: %+v", second)
	}
	xfer.mu.Lock()
	mkdirAfter := xfer.mkdirCount
	xfer.mu.Unlock()
	if mkdirAfter <= mkdirBefore {
		t.Fatalf("expected Mkdir to re-run after invalidation: before=%d after=%d", mkdirBefore, mkdirAfter)
	}
}
