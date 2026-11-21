package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"baiduyunStorage/internal/auth"
	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
	"baiduyunStorage/internal/config"
)

type netdiskAuthImportParams struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken,omitempty"`
	ExpiresIn    int    `json:"expiresIn,omitempty"`
	Root         string `json:"root,omitempty"`
}

type netdiskAuthPollParams struct {
	DeviceCode string `json:"deviceCode"`
	Root       string `json:"root,omitempty"`
}

type netdiskAuditParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
}

func (c *core) remoteRootOf(r bdynd.Repo) string {
	if r.Config.Remotes != nil {
		if v := r.Config.Remotes[bdynd.DefaultRemote]; v != "" {
			return v
		}
	}
	return timeline.AppRepoRoot(filepath.Base(r.Root))
}

func (c *core) localStore(r bdynd.Repo) (*timeline.Store, error) {
	unlockStore := c.lockStore()
	defer unlockStore()
	if existing, ok := c.stores[r.Root]; ok {
		if err := existing.DB.Ping(); err == nil {
			return existing, nil
		}
		_ = existing.Close()
		delete(c.stores, r.Root)
	}
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	if err := os.MkdirAll(layout.Root, 0o755); err != nil {
		return nil, err
	}
	store, err := timeline.NewStore(
		filepath.Join(r.Dir, "timeline", "index.sqlite"),
		layout,
		timeline.NewRemoteLayout(c.remoteRootOf(r)),
		nil,
		timeline.DefaultConfig(),
	)
	if err != nil {
		return nil, err
	}
	if err := store.Init(); err != nil {
		store.Close()
		return nil, err
	}
	store.Log = timeline.DefaultJSONLogger("timeline")
	c.stores[r.Root] = store
	return store, nil
}

func classifyNetdiskCred() (reason string, cfg config.Config) {
	cfg, err := config.LoadActive()
	if err != nil || (!cfg.HasToken() && cfg.AccessToken == "" && cfg.RefreshToken == "") {
		return timeline.WaitMissingCredentials, cfg
	}
	if !cfg.HasToken() {
		return timeline.WaitExpired, cfg
	}
	return "", cfg
}

func (c *core) liveTransfer() timeline.RemoteTransfer {
	if c.transferFor != nil {
		return c.transferFor()
	}
	reason, cfg := classifyNetdiskCred()
	if reason != "" || cfg.ReadOnly {
		return nil
	}
	client := baidu.NewClient(cfg)
	client.Log = func(ctx context.Context, phase string, fields map[string]any) {
		safe := timeline.SafeLogFields{Phase: phase, Outcome: "ok"}
		if remotePath, ok := fields["remotePath"].(string); ok {
			sum := sha256.Sum256([]byte(remotePath))
			safe.RemoteID = hex.EncodeToString(sum[:])[:12]
		}
		if size, ok := fields["size"].(int64); ok {
			safe.Size = size
		}
		if part, ok := fields["part"].(int); ok {
			safe.Part = part
		}
		if parts, ok := fields["parts"].(int); ok {
			safe.Parts = parts
		}
		if hasID, ok := fields["hasUploadID"].(bool); ok {
			safe.HasUploadID = &hasID
		}
		if _, failed := fields["error"].(string); failed {
			safe.Outcome = "failed"
			safe.ErrorCode = "baidu_request_failed"
		}
		if kind, ok := fields["errorKind"].(string); ok {
			safe.ErrorKind = kind
		}
		if code, ok := fields["errorCode"].(string); ok {
			safe.ErrorCode = code
		}
		if requestID, ok := fields["providerRequestId"].(string); ok {
			safe.RequestID = requestID
		}
		if status, ok := fields["httpStatus"].(int); ok {
			safe.HTTPStatus = status
		}
		timeline.DefaultJSONLogger("baidu").Log(ctx, timeline.LogEvent{Op: phase, Fields: safe, Message: phase})
	}
	bt := timeline.NewBoundedTransfer(timeline.BaiduTransfer{Client: client}, 2, 2)
	bt.Log = timeline.DefaultJSONLogger("transfer")
	return bt
}

// afterLocalSnapshot persists the upload task before returning the local snapshot.
// Remote I/O is deliberately deferred to backgroundFlush so a slow or failing netdisk
// never delays node creation or conversation snapshot persistence.
func (c *core) afterLocalSnapshot(ctx context.Context, store *timeline.Store, r bdynd.Repo, item timeline.PendingSync) syncReport {
	remote := c.remoteRootOf(r)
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
func (c *core) scheduleBackgroundFlush(root string) {
	go func() {
		if _, err := c.flushNetdisk(context.Background(), root); err != nil {
			timeline.DefaultJSONLogger("sync").Log(context.Background(), timeline.LogEvent{
				Level: timeline.LevelWarn, Op: "sync.background", Message: err.Error(),
			})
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

type syncStageError struct {
	stage string
	err   error
}

func (e *syncStageError) Error() string { return e.stage + ": " + e.err.Error() }
func (e *syncStageError) Unwrap() error { return e.err }

func withSyncStage(stage string, err error) error {
	if err == nil {
		return nil
	}
	return &syncStageError{stage: stage, err: err}
}

func syncDiagnostic(stage string, err error) *timeline.SyncDiagnostic {
	var staged *syncStageError
	if errors.As(err, &staged) && staged.stage != "" {
		stage = staged.stage
	}
	d := &timeline.SyncDiagnostic{Stage: stage, Provider: "baidu", ErrorKind: "local", Message: safeSyncMessage(err)}
	var apiErr *baidu.APIError
	if errors.As(err, &apiErr) {
		d.ErrorKind = apiErr.Kind
		d.ErrorCode = fmt.Sprintf("%d", apiErr.Code)
		d.HTTPStatus = apiErr.HTTPStatus
		d.RequestID = apiErr.RequestID
		d.Message = apiErr.Message
	}
	return d
}

func safeSyncMessage(err error) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	// Stage wrappers may include safe fixed labels, but never persist a path,
	// URL or arbitrary upstream body in the queue diagnostic.
	if len(msg) > 160 {
		msg = msg[:160] + "…"
	}
	for _, marker := range []string{"access_token", "refresh_token", "secret", "password", "authorization", "http://", "https://", "/"} {
		if strings.Contains(strings.ToLower(msg), marker) {
			return "remote operation failed"
		}
	}
	return msg
}

func diagnosticFields(d *timeline.SyncDiagnostic, attempt int, nextRetryMs int64) timeline.SafeLogFields {
	if d == nil {
		return timeline.SafeLogFields{Attempt: attempt, NextRetryMs: nextRetryMs}
	}
	return timeline.SafeLogFields{Phase: d.Stage, Outcome: "failed", ErrorKind: d.ErrorKind, ErrorCode: d.ErrorCode, RequestID: d.RequestID, HTTPStatus: d.HTTPStatus, Attempt: attempt, NextRetryMs: nextRetryMs}
}

func syncStageLog(ctx context.Context, log timeline.Logger, blockID, stage, outcome string, err error) {
	if log == nil {
		return
	}
	fields := timeline.SafeLogFields{Phase: stage, Outcome: outcome}
	message := "sync stage " + outcome
	level := timeline.LevelInfo
	if err != nil {
		diagnostic := syncDiagnostic(stage, err)
		fields = diagnosticFields(diagnostic, 0, 0)
		message = diagnostic.Message
		level = timeline.LevelWarn
	}
	log.Log(ctx, timeline.LogEvent{Level: level, Op: "sync.stage." + outcome, BlockID: blockID, Message: message, Fields: fields})
}

func (c *core) writeAudit(ctx context.Context, store *timeline.Store, event timeline.SyncAuditEvent) {
	if store == nil {
		return
	}
	if err := store.AppendSyncAudit(event); err != nil && store.Log != nil {
		store.Log.Log(ctx, timeline.LogEvent{
			Level: timeline.LevelError, Op: "sync.audit.write", BlockID: event.BlockID,
			Message: "audit persist failed", Fields: timeline.SafeLogFields{Phase: event.Stage, Outcome: "failed"},
		})
	}
}

func (c *core) uploadPendingItem(ctx context.Context, store *timeline.Store, xfer timeline.RemoteTransfer, item *timeline.PendingSync, projectID string) error {
	audit := func(stage, outcome, objectID string, err error) {
		event := timeline.SyncAuditEvent{
			CommitID: item.CommitID, BlockID: item.BlockID, ObjectID: objectID,
			Stage: stage, Outcome: outcome, Attempt: item.Attempts,
		}
		if objectID != "" && item.Uploads != nil {
			if st, ok := item.Uploads[store.Remote.ObjectPath(objectID)]; ok {
				hasID := st.UploadID != ""
				event.HasUploadID = &hasID
			}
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
	if err := run("remote_layout", "", func() error { return ensureRemoteLayout(ctx, xfer, store.Remote, store.Log) }); err != nil {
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
		if err := run("node_block_upload", "", func() error { return store.UploadBlock(ctx, item.BlockID) }); err != nil {
			return err
		}
	}
	for _, oid := range item.ObjectIDs {
		local := store.Layout.ObjectPath(oid)
		if _, err := os.Stat(local); err != nil {
			audit("content_object_local_missing", "skipped", oid, nil)
			continue
		}
		remotePath := store.Remote.ObjectPath(oid)
		resume := timeline.UploadResume{}
		if item.Uploads != nil {
			resume = item.Uploads[remotePath]
		}
		if resumable, ok := xfer.(timeline.ResumableTransfer); ok {
			if err := run("content_object_upload", oid, func() error {
				return resumable.UploadResumable(ctx, local, remotePath, resume, func(next timeline.UploadResume) error {
					if item.Uploads == nil {
						item.Uploads = map[string]timeline.UploadResume{}
					}
					item.Uploads[remotePath] = next
					hasNext := next.UploadID != ""
					event := timeline.SyncAuditEvent{
						CommitID: item.CommitID, BlockID: item.BlockID, ObjectID: oid,
						Stage: "content_object_checkpoint", Outcome: "done", Attempt: item.Attempts, HasUploadID: &hasNext,
					}
					c.writeAudit(ctx, store, event)
					return store.UpdatePendingUpload(item.CommitID, remotePath, next)
				})
			}); err != nil {
				return err
			}
			continue
		}
		if err := run("content_object_upload", oid, func() error { return xfer.UploadFile(ctx, local, remotePath) }); err != nil {
			return err
		}
	}
	if item.Branch != "" && hasBlock {
		// Describe the whole branch before publishing its tip: a reader that
		// sees the ref can then rebuild the branch from the index and blocks.
		if err := run("branch_index_update", "", func() error {
			idx, err := store.BuildBranchIndex(item.Branch, projectID)
			if err != nil {
				return err
			}
			return store.PublishBranchIndex(ctx, idx)
		}); err != nil {
			return err
		}
		if err := run("branch_list_update", "", func() error {
			list, err := store.BuildBranchList(projectID)
			if err != nil {
				return err
			}
			return store.PublishBranchList(ctx, list)
		}); err != nil {
			return err
		}
		if err := run("branch_ref_update", "", func() error { return store.UpdateRef(ctx, item.Branch, item.CommitID) }); err != nil {
			return err
		}
	}
	if hasBlock {
		if err := run("head_ref_update", "", func() error { return store.UpdateRef(ctx, "HEAD", item.CommitID) }); err != nil {
			return err
		}
	}
	audit("sync_publish", "done", "", nil)
	return nil
}

func (c *core) netdiskAudit(p netdiskAuditParams) (map[string]interface{}, error) {
	if strings.TrimSpace(p.CommitID) == "" {
		return nil, fmt.Errorf("commitId is required")
	}
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	events, err := store.ReadSyncAudit(p.CommitID)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{"commitId": p.CommitID, "events": events}, nil
}

func (c *core) netdiskStatus(root string) (map[string]interface{}, error) {
	r, err := c.ensureRepo(root)
	if err != nil {
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	w, err := store.LoadSyncWait()
	if err != nil {
		return nil, err
	}
	reason, cfg := classifyNetdiskCred()
	expires := ""
	if !cfg.ExpiresAt.IsZero() {
		expires = cfg.ExpiresAt.UTC().Format(time.RFC3339)
	}
	out := map[string]interface{}{
		"appRoot":         timeline.AppRoot,
		"userVisibleRoot": timeline.UserVisibleRoot,
		"remoteRoot":      c.remoteRootOf(*r),
		"tokenValid":      reason == "",
		"expiresAt":       expires,
		"hasApp":          cfg.HasApp(),
		"exception":       reason == timeline.WaitExpired,
		"reason":          reason,
		"pending":         len(w.Pending),
		"waitMessage":     w.Message,
		// Local binding only: status must stay a network-free read.
		"project": map[string]interface{}{
			"projectId": r.Config.ProjectID,
			"name":      r.Config.ProjectName,
			"bound":     r.Config.ProjectID != "",
		},
	}
	if reason == "" && len(w.Pending) > 0 {
		out["reason"] = "pending_flush"
	}
	if len(w.Pending) > 0 {
		pending := w.Pending[0]
		out["syncDiagnostic"] = pending.Diagnostic
		out["syncAttempt"] = pending.Attempts
		out["syncNextRetryMs"] = pending.NextRetryMs
		out["syncCommitId"] = pending.CommitID
	}
	return out, nil
}

func (c *core) netdiskImportToken(ctx context.Context, p netdiskAuthImportParams) (map[string]interface{}, error) {
	if p.AccessToken == "" {
		return nil, errNetdisk("accessToken required")
	}
	cfg, _ := config.Load()
	cfg.AccessToken = p.AccessToken
	if p.RefreshToken != "" {
		cfg.RefreshToken = p.RefreshToken
	}
	cfg.ExpiresAt = time.Now().Add(config.ClampTokenTTL(p.ExpiresIn))
	if err := config.Save(cfg); err != nil {
		return nil, err
	}
	return c.netdiskFlushIfRoot(ctx, p.Root)
}

func (c *core) netdiskBeginAuth(ctx context.Context) (map[string]interface{}, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	if !cfg.HasApp() {
		return nil, errNetdisk("缺少应用 AppKey/SecretKey，请导入 access_token 或配置 BDY 应用凭据")
	}
	dc, err := auth.New().RequestDeviceCode(ctx, cfg.AppKey)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"deviceCode":      dc.DeviceCode,
		"userCode":        dc.UserCode,
		"verificationUrl": dc.VerificationURL,
		"qrcodeUrl":       dc.QRCodeURL,
		"expiresIn":       dc.ExpiresIn,
		"interval":        dc.Interval,
		"appRoot":         timeline.AppRoot,
	}, nil
}

func (c *core) netdiskPollAuth(ctx context.Context, p netdiskAuthPollParams) (map[string]interface{}, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	if !cfg.HasApp() {
		return nil, errNetdisk("missing app credentials")
	}
	tok, err := auth.New().PollToken(ctx, cfg.AppKey, cfg.SecretKey, p.DeviceCode)
	if err != nil {
		return nil, err
	}
	cfg.AccessToken = tok.AccessToken
	cfg.RefreshToken = tok.RefreshToken
	cfg.ExpiresAt = time.Now().Add(config.ClampTokenTTL(tok.ExpiresIn))
	if err := config.Save(cfg); err != nil {
		return nil, err
	}
	return c.netdiskFlushIfRoot(ctx, p.Root)
}

func (c *core) netdiskFlushIfRoot(ctx context.Context, root string) (map[string]interface{}, error) {
	st := map[string]interface{}{"imported": true}
	if root == "" {
		return st, nil
	}
	flushed, err := c.flushNetdisk(ctx, root)
	if err != nil {
		st["flushError"] = err.Error()
		return st, nil
	}
	st["flush"] = flushed
	return st, nil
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
	for i := range w.Pending {
		item := w.Pending[i]
		itemCtx := ctx
		if item.RequestID != "" {
			itemCtx = timeline.WithRequestID(ctx, item.RequestID)
		}
		c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "start", Attempt: item.Attempts + 1})
		if store.Log != nil {
			store.Log.Log(itemCtx, timeline.LogEvent{Op: "sync.item.start", BlockID: item.BlockID, Message: "processing queued snapshot"})
		}
		if err := c.uploadPendingItem(itemCtx, store, xfer, &item, project.ProjectID); err != nil {
			item.Attempts++
			item.NextRetryMs = time.Now().Add(retryDelay(item.Attempts)).UnixMilli()
			item.Diagnostic = syncDiagnostic("sync_upload", err)
			item.LastError = item.Diagnostic.Message
			if queueErr := store.EnqueuePending(item, timeline.WaitUploadError, item.LastError, c.remoteRootOf(*r)); queueErr != nil {
				return nil, queueErr
			}
			c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "retry", Attempt: item.Attempts, Diagnostic: item.Diagnostic})
			if store.Log != nil {
				store.Log.Log(itemCtx, timeline.LogEvent{Level: timeline.LevelWarn, Op: "sync.item.retry", BlockID: item.BlockID, Message: item.LastError, Fields: diagnosticFields(item.Diagnostic, item.Attempts, item.NextRetryMs)})
			}
			continue
		}
		if queueErr := store.RemovePending(item.CommitID); queueErr != nil {
			return nil, queueErr
		}
		c.writeAudit(itemCtx, store, timeline.SyncAuditEvent{CommitID: item.CommitID, BlockID: item.BlockID, Stage: "sync_attempt", Outcome: "done", Attempt: item.Attempts + 1})
		if store.Log != nil {
			store.Log.Log(itemCtx, timeline.LogEvent{Op: "sync.item.done", BlockID: item.BlockID, Message: "queued snapshot synchronized"})
		}
		synced++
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

type netdiskErr string

func (e netdiskErr) Error() string { return string(e) }

func errNetdisk(msg string) error { return netdiskErr(msg) }
