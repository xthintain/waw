package main

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

func syncConcurrencyFromEnv() int {
	raw := strings.TrimSpace(os.Getenv("BDY_SYNC_CONCURRENCY"))
	if raw == "" {
		return timeline.DefaultUploadConcurrency
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return timeline.DefaultUploadConcurrency
	}
	if n > timeline.MaxTransferConcurrency {
		return timeline.MaxTransferConcurrency
	}
	return n
}

func (c *core) isLayoutVerified(remoteRoot string, tag uintptr) bool {
	c.cacheMu.Lock()
	saved, ok := c.verifiedLayouts[remoteRoot]
	c.cacheMu.Unlock()
	return ok && saved == tag
}

func (c *core) markLayoutVerified(remoteRoot string, tag uintptr) {
	if remoteRoot == "" {
		return
	}
	c.cacheMu.Lock()
	c.verifiedLayouts[remoteRoot] = tag
	c.cacheMu.Unlock()
}

func (c *core) invalidateLayoutCache(remoteRoot string) {
	c.cacheMu.Lock()
	delete(c.verifiedLayouts, remoteRoot)
	c.cacheMu.Unlock()
}

func isMissingRemoteDirError(err error) bool {
	if err == nil {
		return false
	}
	if baidu.IsNotFound(err) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "parent directory") || strings.Contains(msg, "not exist")
}

func (c *core) ensureRemoteLayoutCached(ctx context.Context, xfer timeline.RemoteTransfer, remote timeline.RemoteLayout, log timeline.Logger) error {
	tag := c.xferCacheTag(xfer)
	if c.isLayoutVerified(remote.Root, tag) {
		return nil
	}
	if err := ensureRemoteLayout(ctx, xfer, remote, log); err != nil {
		return err
	}
	c.markLayoutVerified(remote.Root, tag)
	return nil
}

// afterLocalSnapshot persists the upload task before returning the local snapshot.
// Remote I/O is deliberately deferred to backgroundFlush so a slow or failing netdisk
// never delays node creation or conversation snapshot persistence.
func (c *core) afterLocalSnapshot(ctx context.Context, store *timeline.Store, r bdynd.Repo, item timeline.PendingSync) syncReport {
	remote := c.remoteRootOf(r)
	if len(item.ObjectIDs) > 0 {
		if unsynced, err := store.DB.FilterUnsyncedObjects(remote, item.ObjectIDs); err == nil {
			item.ObjectIDs = unsynced
		} else {
			item.ObjectIDs = timeline.DedupeObjectIDs(item.ObjectIDs)
		}
	}
	reason, _ := classifyNetdiskCred()
	if c.transferFor != nil {
		reason = ""
	}
	message := "快照已本地持久化，等待后台同步到百度网盘"
	if reason == timeline.WaitMissingCredentials {
		message = "网盘凭据未就绪，快照已暂存在本地"
	}
	if reason == timeline.WaitExpired {
		message = "网盘凭据已过期（有效期 1 个月），快照已暂存在本地，请重新登录后同步"
	}
	waitReason := reason
	if waitReason == "" {
		waitReason = "queued"
	}
	queueErr := store.EnqueuePending(item, waitReason, message, remote)
	w, loadErr := store.LoadSyncWait()
	if queueErr != nil || loadErr != nil {
		message = "快照已本地持久化，但同步队列写入失败；可稍后手动同步"
	}
	c.writeAudit(ctx, store, timeline.SyncAuditEvent{
		CommitID: item.CommitID, BlockID: item.BlockID, Stage: "local_snapshot_queued", Outcome: "done",
	})
	if store.Log != nil {
		store.Log.Log(ctx, timeline.LogEvent{Level: timeline.LevelInfo, Op: "sync.queued", BlockID: item.BlockID, Message: message})
	}
	// Missing/expired credentials must only persist the task. Starting a worker
	// would immediately fail and can race with process/test shutdown.
	if c.liveTransfer() != nil {
		c.scheduleBackgroundFlush(r.Root)
	}
	return syncReport{
		State:       "queued",
		Reason:      waitReason,
		Exception:   reason == timeline.WaitExpired,
		Pending:     len(w.Pending),
		Message:     message,
		RemoteRoot:  remote,
		AppRoot:     timeline.AppRoot,
		UserVisible: timeline.UserVisibleRoot,
	}
}

// scheduleBackgroundFlush deliberately avoids core.mu: snapshots, tree.list, and
// chat-adjacent tree operations must never wait for slow remote I/O. transferMu
// serializes uploads; queue and audit live in the per-repo SQLite store.
// Repeated bursts on the same root coalesce into at most one follow-up pass.
func (c *core) scheduleBackgroundFlush(root string) {
	c.flushMu.Lock()
	if c.flushingRoots[root] {
		c.flushAgainRoots[root] = true
		c.flushMu.Unlock()
		return
	}
	c.flushingRoots[root] = true
	c.flushMu.Unlock()

	go func() {
		for {
			if _, err := c.flushNetdisk(context.Background(), root); err != nil {
				timeline.DefaultJSONLogger("sync").Log(context.Background(), timeline.LogEvent{
					Level: timeline.LevelWarn, Op: "sync.background", Message: sanitizeErrorText(err.Error()),
				})
			}
			c.flushMu.Lock()
			if c.flushAgainRoots[root] {
				delete(c.flushAgainRoots, root)
				c.flushMu.Unlock()
				continue
			}
			delete(c.flushingRoots, root)
			c.flushMu.Unlock()
			return
		}
	}()
}

// ensureRemoteLayout creates the required cloud layout parent-to-child before
// any precreate/upload. It starts below the application sandbox (which Baidu
// provisions) and never treats an arbitrary provider error as success: a
// failed Mkdir is ignored only after Exists confirms the exact directory.
func ensureRemoteLayout(ctx context.Context, xfer timeline.RemoteTransfer, remote timeline.RemoteLayout, log timeline.Logger) error {
	dirs, ok := xfer.(timeline.DirectoryTransfer)
	if !ok {
		return nil
	}
	paths := remoteLayoutDirs(remote)
	for _, remotePath := range paths {
		if log != nil {
			log.Log(ctx, timeline.LogEvent{Op: "remote.layout.mkdir.start", Message: "ensuring remote directory"})
		}
		err := dirs.Mkdir(ctx, remotePath)
		if err != nil {
			exists, existsErr := xfer.Exists(ctx, remotePath)
			if existsErr != nil || !exists {
				return fmt.Errorf("create remote directory: %w", err)
			}
			if log != nil {
				log.Log(ctx, timeline.LogEvent{Op: "remote.layout.exists", Message: "remote directory already exists"})
			}
			continue
		}
		if log != nil {
			log.Log(ctx, timeline.LogEvent{Op: "remote.layout.mkdir.done", Message: "remote directory created"})
		}
	}
	return nil
}

func remoteLayoutDirs(remote timeline.RemoteLayout) []string {
	root := remote.Root
	appPrefix := timeline.AppRoot + "/"
	if strings.HasPrefix(root, appPrefix) {
		rel := strings.TrimPrefix(root, appPrefix)
		current := timeline.AppRoot
		paths := make([]string, 0, 8)
		for _, part := range strings.Split(rel, "/") {
			if part == "" {
				continue
			}
			current += "/" + part
			paths = append(paths, current)
		}
		paths = append(paths,
			remote.ArchivesDir(),
			remote.RefsDir(),
			remote.RefsDir()+"/heads",
			remote.TimelinesDir(),
			remote.CheckpointsDir(),
			remote.Root+"/objects",
			remote.Root+"/objects/sha256",
		)
		return paths
	}
	return []string{root, remote.ArchivesDir(), remote.RefsDir(), remote.RefsDir() + "/heads", remote.TimelinesDir(), remote.CheckpointsDir(), remote.Root + "/objects", remote.Root + "/objects/sha256"}
}

func (c *core) uploadPendingItem(ctx context.Context, store *timeline.Store, xfer timeline.RemoteTransfer, item *timeline.PendingSync, projectID string) error {
	return c.uploadPendingItemWithOpts(ctx, store, xfer, item, projectID, false)
}

func (c *core) uploadPendingItemWithOpts(
	ctx context.Context,
	store *timeline.Store,
	xfer timeline.RemoteTransfer,
	item *timeline.PendingSync,
	projectID string,
	deferPublish bool,
) error {
	var uploadsMu sync.Mutex
	audit := func(stage, outcome, objectID string, err error) {
		event := timeline.SyncAuditEvent{
			CommitID: item.CommitID, BlockID: item.BlockID, ObjectID: objectID,
			Stage: stage, Outcome: outcome, Attempt: item.Attempts,
		}
		if objectID != "" {
			uploadsMu.Lock()
			if item.Uploads != nil {
				if st, ok := item.Uploads[store.Remote.ObjectPath(objectID)]; ok {
					hasID := st.UploadID != ""
					event.HasUploadID = &hasID
				}
			}
			uploadsMu.Unlock()
		}
		if err != nil {
			event.Diagnostic = syncDiagnostic(stage, err)
		}
		c.writeAudit(ctx, store, event)
	}
	run := func(stage, objectID string, work func() error) error {
		audit(stage, "start", objectID, nil)
		syncStageLog(ctx, store.Log, item.BlockID, stage, "start", nil)
		if err := work(); err != nil {
			staged := withSyncStage(stage, err)
			audit(stage, "failed", objectID, staged)
			syncStageLog(ctx, store.Log, item.BlockID, stage, "failed", staged)
			return staged
		}
		audit(stage, "done", objectID, nil)
		syncStageLog(ctx, store.Log, item.BlockID, stage, "done", nil)
		return nil
	}
	if err := run("remote_layout", "", func() error {
		return c.ensureRemoteLayoutCached(ctx, xfer, store.Remote, store.Log)
	}); err != nil {
		return err
	}
	prev := store.Transfer
	store.Transfer = xfer
	defer func() { store.Transfer = prev }()
	// The one-time git backup is a batch of content objects with no block or
	// timeline node of its own; it must upload those objects without trying to
	// publish a block, branch or HEAD.
	blockState, err := store.DB.BlockState(item.BlockID)
	if err != nil {
		return err
	}
	hasBlock := blockState != ""
	if hasBlock {
		if err := run("node_block_upload", "", func() error {
			err := store.UploadBlock(ctx, item.BlockID)
			if isMissingRemoteDirError(err) {
				c.invalidateLayoutCache(store.Remote.Root)
			}
			return err
		}); err != nil {
			return err
		}
	}

	pendingOIDs, err := store.FilterUnsyncedObjects(item.ObjectIDs)
	if err != nil {
		pendingOIDs = timeline.DedupeObjectIDs(item.ObjectIDs)
	}
	if err := c.uploadPendingObjects(ctx, store, xfer, item, pendingOIDs, &uploadsMu, audit, run); err != nil {
		return err
	}
	if deferPublish {
		return nil
	}
	return c.publishPendingBranch(ctx, store, xfer, item, projectID, hasBlock)
}

func (c *core) uploadPendingObjects(
	ctx context.Context,
	store *timeline.Store,
	xfer timeline.RemoteTransfer,
	item *timeline.PendingSync,
	pendingOIDs []string,
	uploadsMu *sync.Mutex,
	audit func(stage, outcome, objectID string, err error),
	run func(stage, objectID string, work func() error) error,
) error {
	if len(pendingOIDs) == 0 {
		return nil
	}
	uploadOne := func(uploadCtx context.Context, oid string) error {
		local := store.LocalObjectPath(oid)
		if local == "" {
			audit("content_object_local_missing", "skipped", oid, nil)
			return nil
		}
		remotePath := store.Remote.ObjectPath(oid)
		var resume timeline.UploadResume
		uploadsMu.Lock()
		if item.Uploads != nil {
			resume = item.Uploads[remotePath]
		}
		uploadsMu.Unlock()

		useResumable := false
		if _, ok := xfer.(timeline.ResumableTransfer); ok {
			if resume.UploadID != "" {
				useResumable = true
			} else if info, statErr := os.Stat(local); statErr == nil && info.Size() > baidu.ChunkSize {
				// Small single-chunk files (<=4MB) skip per-part uploads_json
				// checkpointing so SQLite does not rewrite the entire map O(N^2).
				useResumable = true
			}
		}

		var uploadErr error
		if useResumable {
			resumable := xfer.(timeline.ResumableTransfer)
			uploadErr = run("content_object_upload", oid, func() error {
				err := resumable.UploadResumable(uploadCtx, local, remotePath, resume, func(next timeline.UploadResume) error {
					uploadsMu.Lock()
					if item.Uploads == nil {
						item.Uploads = map[string]timeline.UploadResume{}
					}
					item.Uploads[remotePath] = next
					uploadsMu.Unlock()
					hasNext := next.UploadID != ""
					event := timeline.SyncAuditEvent{
						CommitID: item.CommitID, BlockID: item.BlockID, ObjectID: oid,
						Stage: "content_object_checkpoint", Outcome: "done", Attempt: item.Attempts, HasUploadID: &hasNext,
					}
					c.writeAudit(uploadCtx, store, event)
					return store.UpdatePendingUpload(item.CommitID, remotePath, next)
				})
				if err != nil {
					if isMissingRemoteDirError(err) {
						c.invalidateLayoutCache(store.Remote.Root)
					}
					return err
				}
				uploadsMu.Lock()
				delete(item.Uploads, remotePath)
				uploadsMu.Unlock()
				_ = store.DeletePendingUpload(item.CommitID, remotePath)
				return nil
			})
		} else {
			uploadErr = run("content_object_upload", oid, func() error {
				err := xfer.UploadFile(uploadCtx, local, remotePath)
				if isMissingRemoteDirError(err) {
					c.invalidateLayoutCache(store.Remote.Root)
				}
				return err
			})
		}
		if uploadErr != nil {
			return uploadErr
		}
		_ = store.MarkRemoteObjectSynced(oid)
		return nil
	}

	workers := syncConcurrencyFromEnv()
	if workers > len(pendingOIDs) {
		workers = len(pendingOIDs)
	}
	if workers <= 1 {
		for _, oid := range pendingOIDs {
			if err := uploadOne(ctx, oid); err != nil {
				return err
			}
		}
		return nil
	}

	uploadCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	jobs := make(chan string)
	var (
		errMu    sync.Mutex
		firstErr error
		wg       sync.WaitGroup
	)
	recordErr := func(err error) {
		errMu.Lock()
		if firstErr == nil {
			firstErr = err
			cancel()
		}
		errMu.Unlock()
	}

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for oid := range jobs {
				if uploadCtx.Err() != nil {
					return
				}
				if err := uploadOne(uploadCtx, oid); err != nil {
					recordErr(err)
					return
				}
			}
		}()
	}

sendOIDs:
	for _, oid := range pendingOIDs {
		select {
		case <-uploadCtx.Done():
			break sendOIDs
		case jobs <- oid:
		}
	}
	close(jobs)
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}
	return ctx.Err()
}

func (c *core) publishPendingBranch(
	ctx context.Context,
	store *timeline.Store,
	xfer timeline.RemoteTransfer,
	item *timeline.PendingSync,
	projectID string,
	hasBlock bool,
) error {
	prev := store.Transfer
	store.Transfer = xfer
	defer func() { store.Transfer = prev }()

	audit := func(stage, outcome string, err error) {
		event := timeline.SyncAuditEvent{
			CommitID: item.CommitID, BlockID: item.BlockID,
			Stage: stage, Outcome: outcome, Attempt: item.Attempts,
		}
		if err != nil {
			event.Diagnostic = syncDiagnostic(stage, err)
		}
		c.writeAudit(ctx, store, event)
	}
	run := func(stage string, work func() error) error {
		audit(stage, "start", nil)
		syncStageLog(ctx, store.Log, item.BlockID, stage, "start", nil)
		if err := work(); err != nil {
			staged := withSyncStage(stage, err)
			audit(stage, "failed", staged)
			syncStageLog(ctx, store.Log, item.BlockID, stage, "failed", staged)
			return staged
		}
		audit(stage, "done", nil)
		syncStageLog(ctx, store.Log, item.BlockID, stage, "done", nil)
		return nil
	}

	if item.Branch != "" && hasBlock {
		// Describe the whole branch before publishing its tip: a reader that
		// sees the ref can then rebuild the branch from the index and blocks.
		if err := run("branch_index_update", func() error {
			idx, err := store.BuildBranchIndex(item.Branch, projectID)
			if err != nil {
				return err
			}
			return store.PublishBranchIndex(ctx, idx)
		}); err != nil {
			return err
		}
		if err := run("branch_list_update", func() error {
			list, err := store.BuildBranchList(projectID)
			if err != nil {
				return err
			}
			return store.PublishBranchList(ctx, list)
		}); err != nil {
			return err
		}
		if err := run("branch_ref_update", func() error { return store.UpdateRef(ctx, item.Branch, item.CommitID) }); err != nil {
			return err
		}
	}
	if hasBlock {
		if err := run("head_ref_update", func() error { return store.UpdateRef(ctx, "HEAD", item.CommitID) }); err != nil {
			return err
		}
	}
	audit("sync_publish", "done", nil)
	return nil
}

func (c *core) flushNetdisk(ctx context.Context, root string) (map[string]interface{}, error) {
	reason, _ := classifyNetdiskCred()
	if c.transferFor == nil && reason != "" {
		msg := "waiting for netdisk credentials"
		if reason == timeline.WaitExpired {
			msg = "netdisk credentials expired"
		}
		return nil, errNetdisk(msg)
	}
	r, err := c.ensureRepo(root)
	if err != nil {
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	xfer := c.liveTransfer()
	if xfer == nil {
		return nil, errNetdisk("waiting for netdisk credentials")
	}

	// Only one transfer loop may contact the provider. It intentionally does not
	// hold core.mu while doing remote I/O, and SQLite statements stay short.
	unlockTransfer := c.lockTransfer()
	defer unlockTransfer()

	project, err := c.ensureRemoteProject(ctx, xfer, r)
	if err != nil {
		return nil, err
	}

	w, err := store.LoadSyncWait()
	if err != nil {
		return nil, err
	}

	synced := 0
	var deferred []timeline.PendingSync

	itemContext := func(item timeline.PendingSync) context.Context {
		if item.RequestID != "" {
			return timeline.WithRequestID(ctx, item.RequestID)
		}
		return ctx
	}
	hasBlockFor := func(item timeline.PendingSync) bool {
		if item.BlockID == "" {
			return false
		}
		state, err := store.DB.BlockState(item.BlockID)
		return err == nil && state != ""
	}
	completeItem := func(item timeline.PendingSync) error {
		if queueErr := store.RemovePending(item.CommitID); queueErr != nil {
			return queueErr
		}
		itemCtx := itemContext(item)
		c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "done", Attempt: item.Attempts + 1})
		if store.Log != nil {
			store.Log.Log(itemCtx, timeline.LogEvent{Op: "sync.item.done", BlockID: item.BlockID, Message: "queued snapshot synchronized"})
		}
		synced++
		return nil
	}
	recordRetry := func(item timeline.PendingSync, err error) error {
		itemCtx := itemContext(item)
		item.Attempts++
		item.NextRetryMs = time.Now().Add(retryDelay(item.Attempts)).UnixMilli()
		item.Diagnostic = syncDiagnostic("sync_upload", err)
		item.LastError = item.Diagnostic.Message
		if queueErr := store.EnqueuePending(item, timeline.WaitUploadError, item.LastError, c.remoteRootOf(*r)); queueErr != nil {
			return queueErr
		}
		c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "retry", Attempt: item.Attempts, Diagnostic: item.Diagnostic})
		if store.Log != nil {
			store.Log.Log(itemCtx, timeline.LogEvent{Level: timeline.LevelWarn, Op: "sync.item.retry", BlockID: item.BlockID, Message: item.LastError, Fields: diagnosticFields(item.Diagnostic, item.Attempts, item.NextRetryMs)})
		}
		return nil
	}
	flushDeferred := func() error {
		if len(deferred) == 0 {
			return nil
		}
		last := deferred[len(deferred)-1]
		if err := c.publishPendingBranch(itemContext(last), store, xfer, &last, project.ProjectID, true); err != nil {
			if retryErr := recordRetry(last, err); retryErr != nil {
				return retryErr
			}
			deferred = nil
			return nil
		}
		for _, doneItem := range deferred {
			if err := completeItem(doneItem); err != nil {
				return err
			}
		}
		deferred = nil
		return nil
	}

	for i := range w.Pending {
		item := w.Pending[i]
		itemCtx := itemContext(item)
		hasBlock := hasBlockFor(item)
		if len(deferred) > 0 && (!hasBlock || item.Branch == "" || item.Branch != deferred[0].Branch) {
			if err := flushDeferred(); err != nil {
				return nil, err
			}
		}
		canDefer := hasBlock && item.Branch != "" && i+1 < len(w.Pending) &&
			w.Pending[i+1].Branch == item.Branch && hasBlockFor(w.Pending[i+1])

		c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "start", Attempt: item.Attempts + 1})
		if store.Log != nil {
			store.Log.Log(itemCtx, timeline.LogEvent{Op: "sync.item.start", BlockID: item.BlockID, Message: "processing queued snapshot"})
		}
		if err := c.uploadPendingItemWithOpts(itemCtx, store, xfer, &item, project.ProjectID, canDefer); err != nil {
			// Publish any previously deferred same-branch items whose blocks and
			// objects already reached the remote before recording this failure.
			if flushErr := flushDeferred(); flushErr != nil {
				return nil, flushErr
			}
			if retryErr := recordRetry(item, err); retryErr != nil {
				return nil, retryErr
			}
			continue
		}
		if canDefer {
			deferred = append(deferred, item)
			continue
		}
		for _, doneItem := range deferred {
			if err := completeItem(doneItem); err != nil {
				return nil, err
			}
		}
		deferred = nil
		if err := completeItem(item); err != nil {
			return nil, err
		}
	}
	if err := flushDeferred(); err != nil {
		return nil, err
	}

	final, err := store.LoadSyncWait()
	if err != nil {
		return nil, err
	}
	state := "synced"
	if len(final.Pending) > 0 {
		state = "waiting"
	}
	return map[string]interface{}{
		"synced":     synced,
		"pending":    len(final.Pending),
		"remoteRoot": c.remoteRootOf(*r),
		"state":      state,
	}, nil
}

func retryDelay(attempts int) time.Duration {
	if attempts < 1 {
		attempts = 1
	}
	if attempts > 8 {
		attempts = 8
	}
	return time.Second * time.Duration(1<<(attempts-1))
}
