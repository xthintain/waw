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
	if existing, ok := c.getStoreLocked(r.Root); ok {
		if err := existing.DB.Ping(); err == nil {
			return existing, nil
		}
		if stale := c.removeStoreLocked(r.Root); stale != nil {
			_ = stale.Close()
		}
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
	c.putStoreLocked(r.Root, store)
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
	concurrency := syncConcurrencyFromEnv()
	bt := timeline.NewBoundedTransfer(timeline.BaiduTransfer{Client: client}, concurrency, concurrency)
	bt.Log = timeline.DefaultJSONLogger("transfer")
	return bt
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
		st["flushError"] = sanitizeErrorText(err.Error())
		return st, nil
	}
	st["flush"] = flushed
	return st, nil
}

type netdiskErr string

func (e netdiskErr) Error() string { return string(e) }

func errNetdisk(msg string) error { return netdiskErr(msg) }
