package main

import (
	"context"
	"os"
	"path/filepath"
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

func (c *core) remoteRootOf(r bdynd.Repo) string {
	if r.Config.Remotes != nil {
		if v := r.Config.Remotes[bdynd.DefaultRemote]; v != "" {
			return v
		}
	}
	return timeline.AppRepoRoot(filepath.Base(r.Root))
}

func (c *core) localStore(r bdynd.Repo) (*timeline.Store, error) {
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
	bt := timeline.NewBoundedTransfer(timeline.BaiduTransfer{Client: baidu.NewClient(cfg)}, 2, 2)
	bt.Log = timeline.DefaultJSONLogger("transfer")
	return bt
}

func (c *core) afterLocalSnapshot(ctx context.Context, store *timeline.Store, r bdynd.Repo, item timeline.PendingSync) syncReport {
	remote := c.remoteRootOf(r)
	rep := syncReport{RemoteRoot: remote, AppRoot: timeline.AppRoot, UserVisible: timeline.UserVisibleRoot}
	reason, _ := classifyNetdiskCred()
	if c.transferFor != nil {
		reason = ""
	}
	xfer := c.liveTransfer()
	if reason != "" || xfer == nil {
		if reason == "" {
			reason = timeline.WaitMissingCredentials
		}
		msg := "网盘凭据未就绪，快照已暂存在本地"
		if reason == timeline.WaitExpired {
			msg = "网盘凭据已过期（有效期 1 个月），快照已暂存在本地，请重新登录后同步"
		}
		_ = timeline.EnqueuePending(store.Layout, item, reason, msg, remote)
		w, _ := timeline.LoadSyncWait(store.Layout)
		if store.Log != nil {
			store.Log.Log(ctx, timeline.LogEvent{Level: timeline.LevelWarn, Op: "sync.wait", BlockID: item.BlockID, Message: msg})
		}
		rep.State = "waiting"
		rep.Reason = reason
		rep.Exception = reason == timeline.WaitExpired
		rep.Pending = len(w.Pending)
		rep.Message = msg
		return rep
	}
	if err := c.uploadPendingItem(ctx, store, xfer, item); err != nil {
		_ = timeline.EnqueuePending(store.Layout, item, timeline.WaitUploadError, err.Error(), remote)
		w, _ := timeline.LoadSyncWait(store.Layout)
		if store.Log != nil {
			store.Log.Log(ctx, timeline.LogEvent{Level: timeline.LevelError, Op: "sync.wait", BlockID: item.BlockID, Message: err.Error()})
		}
		rep.State = "waiting"
		rep.Reason = timeline.WaitUploadError
		rep.Exception = true
		rep.Pending = len(w.Pending)
		rep.Message = err.Error()
		return rep
	}
	_ = timeline.RemovePending(store.Layout, item.CommitID)
	w, _ := timeline.LoadSyncWait(store.Layout)
	if store.Log != nil {
		store.Log.Log(ctx, timeline.LogEvent{Op: "sync.ok", BlockID: item.BlockID, Message: "uploaded"})
	}
	rep.State = "synced"
	rep.Pending = len(w.Pending)
	return rep
}

func (c *core) uploadPendingItem(ctx context.Context, store *timeline.Store, xfer timeline.RemoteTransfer, item timeline.PendingSync) error {
	prev := store.Transfer
	store.Transfer = xfer
	defer func() { store.Transfer = prev }()
	if err := store.UploadBlock(ctx, item.BlockID); err != nil {
		return err
	}
	for _, oid := range item.ObjectIDs {
		local := store.Layout.ObjectPath(oid)
		if _, err := os.Stat(local); err != nil {
			continue
		}
		if err := xfer.UploadFile(ctx, local, store.Remote.ObjectPath(oid)); err != nil {
			return err
		}
	}
	if item.Branch != "" {
		if err := store.UpdateRef(ctx, item.Branch, item.CommitID); err != nil {
			return err
		}
	}
	return store.UpdateRef(ctx, "HEAD", item.CommitID)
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
	defer store.Close()
	w, err := timeline.LoadSyncWait(store.Layout)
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
	}
	if reason == "" && len(w.Pending) > 0 {
		out["reason"] = "pending_flush"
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
	defer store.Close()
	w, err := timeline.LoadSyncWait(store.Layout)
	if err != nil {
		return nil, err
	}
	xfer := c.liveTransfer()
	if xfer == nil {
		return nil, errNetdisk("waiting for netdisk credentials")
	}
	var left []timeline.PendingSync
	synced := 0
	for _, item := range w.Pending {
		if err := c.uploadPendingItem(ctx, store, xfer, item); err != nil {
			left = append(left, item)
			w.Reason = timeline.WaitUploadError
			w.Message = err.Error()
			continue
		}
		synced++
	}
	w.Pending = left
	if err := timeline.SaveSyncWait(store.Layout, w); err != nil {
		return nil, err
	}
	state := "synced"
	if len(left) > 0 {
		state = "waiting"
	}
	return map[string]interface{}{
		"synced":     synced,
		"pending":    len(left),
		"remoteRoot": c.remoteRootOf(*r),
		"state":      state,
	}, nil
}

type netdiskErr string

func (e netdiskErr) Error() string { return string(e) }

func errNetdisk(msg string) error { return netdiskErr(msg) }
