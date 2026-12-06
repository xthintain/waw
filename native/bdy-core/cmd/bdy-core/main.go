// bdy-core：baiduyunStorage 的纯库 JSON-RPC 入口（stdio 帧协议）。
// 舍弃 CLI 命令面，暴露树/快照/timeline 方法集供 agent-service 经
// stdin/stdout 4 字节大端长度前缀 JSON 帧调用（复用 waw-remote-agent 帧协议）。
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"time"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

const maxFrameBytes = 16 << 20

type request struct {
	ID        string          `json:"id"`
	Method    string          `json:"method"`
	Token     string          `json:"token"`
	RequestID string          `json:"requestId,omitempty"`
	Params    json.RawMessage `json:"params"`
}

type response struct {
	ID     string      `json:"id"`
	OK     bool        `json:"ok"`
	Result interface{} `json:"result,omitempty"`
	Error  string      `json:"error,omitempty"`
}

// ---- 方法参数/结果 ----

type treeInitParams struct {
	Root       string `json:"root"`
	RemoteRoot string `json:"remoteRoot,omitempty"`
}

type treeInitResult struct {
	Dir               string `json:"dir"`
	Origin            string `json:"origin,omitempty"`
	BackupOnce        bool   `json:"backupOnce,omitempty"`
	BackupManifestOID string `json:"backupManifestOid,omitempty"`
	Imported          int    `json:"imported,omitempty"`
	// AlreadyMounted is true when a previous mount was found and re-importing
	// git history was skipped.
	AlreadyMounted bool `json:"alreadyMounted,omitempty"`
}

type branchInfo struct {
	Branch  string `json:"branch"`
	BaseSHA string `json:"baseSha"`
	NodeID  string `json:"nodeId"`
	TimeMs  int64  `json:"timeMs,omitempty"`
}

type branchesPendingResult struct {
	Pending       []branchInfo `json:"pending"`
	CurrentBranch string       `json:"currentBranch"`
}

type branchesConsumeResult struct {
	Forks         []nodeInfo `json:"forks"`
	Consumed      int        `json:"consumed"`
	CurrentBranch string     `json:"currentBranch"`
}

type statusParams struct {
	Root string `json:"root"`
}
type addParams struct {
	Root  string   `json:"root"`
	Paths []string `json:"paths,omitempty"`
}

type snapshotParams struct {
	Root         string          `json:"root"`
	Message      string          `json:"message"`
	ParentID     string          `json:"parentId,omitempty"`
	Conversation json.RawMessage `json:"conversation,omitempty"`
	Archive      bool            `json:"archive,omitempty"`
}

type snapshotResult struct {
	CommitID string     `json:"commitId"`
	ParentID string     `json:"parentId,omitempty"`
	Seq      uint64     `json:"seq"`
	Branch   string     `json:"branch"`
	Message  string     `json:"message"`
	Files    []string   `json:"files,omitempty"`
	Forked   bool       `json:"forked,omitempty"`
	Sync     syncReport `json:"sync"`
}

type syncReport struct {
	State       string `json:"state"`
	Reason      string `json:"reason,omitempty"`
	Exception   bool   `json:"exception,omitempty"`
	Pending     int    `json:"pending"`
	Message     string `json:"message,omitempty"`
	RemoteRoot  string `json:"remoteRoot,omitempty"`
	AppRoot     string `json:"appRoot,omitempty"`
	UserVisible string `json:"userVisibleRoot,omitempty"`
}

type listResult struct {
	Nodes []nodeInfo `json:"nodes"`
}

type nodeInfo struct {
	CommitID      string `json:"commitId"`
	ParentID      string `json:"parentId,omitempty"`
	Branch        string `json:"branch"`
	Seq           uint64 `json:"seq"`
	Message       string `json:"message"`
	TimeMs        uint64 `json:"timeMs"`
	GitSHA        string `json:"gitSha,omitempty"`
	GitParentSHA  string `json:"gitParentSha,omitempty"`
	ManifestOID   string `json:"manifestOid,omitempty"`
	FormatVersion uint64 `json:"formatVersion,omitempty"`
	Kind          string `json:"kind,omitempty"`
	// MergeSources are the extra parents of a merge node; empty for every
	// ordinary node, so existing clients keep the single-parent shape.
	MergeSources []string `json:"mergeSources,omitempty"`
}

type timelineStatusParams struct {
	Root string `json:"root"`
}

// ---- 服务 ----

type cachedRemoteProject struct {
	project bdynd.RemoteProject
	localID string
	xferTag uintptr
	expires time.Time
}

// core 持有按 root 缓存的 bdynd.Repo，避免每次调用重复 Open。
type core struct {
	mu           chan struct{}
	repoMu       chan struct{}
	storeMu      chan struct{}
	transferMu   chan struct{}
	repos        map[string]*bdynd.Repo
	stores       map[string]*timeline.Store
	transferFor  func() timeline.RemoteTransfer
	panClientFor func() (baidu.Client, error)
	restoreTx    map[string]*restorePrepared
	// retryEvery is set only by main(); zero disables the background retry
	// scheduler so tests stay deterministic.
	retryEvery time.Duration

	cacheMu          sync.Mutex
	verifiedLayouts  map[string]uintptr
	verifiedProjects map[string]cachedRemoteProject

	flushMu         sync.Mutex
	flushingRoots   map[string]bool
	flushAgainRoots map[string]bool
}

func newCore() *core {
	c := &core{
		mu:               make(chan struct{}, 1),
		repoMu:           make(chan struct{}, 1),
		storeMu:          make(chan struct{}, 1),
		transferMu:       make(chan struct{}, 1),
		repos:            make(map[string]*bdynd.Repo),
		stores:           make(map[string]*timeline.Store),
		restoreTx:        make(map[string]*restorePrepared),
		verifiedLayouts:  make(map[string]uintptr),
		verifiedProjects: make(map[string]cachedRemoteProject),
		flushingRoots:    make(map[string]bool),
		flushAgainRoots:  make(map[string]bool),
	}
	return c
}

// xferCacheTag returns a stable identity for injected test transfers so
// swapping mock transfers invalidates per-root caches, while production
// transfers (which construct a fresh BoundedTransfer wrapper per call) share
// tag 0 and reuse the cache across flushes.
func (c *core) xferCacheTag(xfer timeline.RemoteTransfer) uintptr {
	if c.transferFor == nil || xfer == nil {
		return 0
	}
	v := reflect.ValueOf(xfer)
	if v.Kind() == reflect.Ptr {
		return v.Pointer()
	}
	return 0
}

func cloneRepo(r *bdynd.Repo) *bdynd.Repo {
	if r == nil {
		return nil
	}
	cp := *r
	if r.Config.Remotes != nil {
		cp.Config.Remotes = make(map[string]string, len(r.Config.Remotes))
		for k, v := range r.Config.Remotes {
			cp.Config.Remotes[k] = v
		}
	}
	return &cp
}

// close releases every cached store. The daemon relies on process exit in
// production; tests need the SQLite handles closed so Windows can remove the
// temporary directories.
func (c *core) close() {
	unlock := c.lockStore()
	defer unlock()
	for root, store := range c.stores {
		_ = store.Close()
		delete(c.stores, root)
	}
}

func (c *core) repo(root string) (*bdynd.Repo, error) {
	unlock := c.lockRepos()
	defer unlock()
	if r, ok := c.repos[root]; ok {
		return cloneRepo(r), nil
	}
	r, err := bdynd.Open(root)
	if err != nil {
		return nil, err
	}
	c.repos[root] = &r
	return cloneRepo(&r), nil
}

func (c *core) lockRepos() func() {
	c.repoMu <- struct{}{}
	return func() { <-c.repoMu }
}

func (c *core) lock() func() {
	c.mu <- struct{}{}
	return func() { <-c.mu }
}

func (c *core) lockStore() func() {
	c.storeMu <- struct{}{}
	return func() { <-c.storeMu }
}

func (c *core) lockTransfer() func() {
	c.transferMu <- struct{}{}
	return func() { <-c.transferMu }
}

func (c *core) handle(ctx context.Context, req request) response {
	if req.RequestID != "" {
		ctx = timeline.WithRequestID(ctx, req.RequestID)
	}
	timeline.DefaultJSONLogger("rpc").Log(ctx, timeline.LogEvent{Op: "rpc", Message: req.Method})
	resp := response{ID: req.ID}
	switch req.Method {
	case "ping":
		resp.OK = true
		resp.Result = map[string]interface{}{"pong": time.Now().UnixMilli()}
		return resp

	case "tree.init":
		var p treeInitParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		root := filepath.Clean(p.Root)
		remoteRoot := p.RemoteRoot
		if remoteRoot == "" {
			remoteRoot = baidundDefaultRemoteRoot(filepath.Base(root))
		}
		unlock := c.lock()
		defer unlock()
		r, err := bdynd.Init(root, bdynd.InitOptions{RemoteName: bdynd.DefaultRemote, RemoteRoot: remoteRoot})
		if err != nil {
			return fail(ctx, resp, err)
		}
		unlockRepos := c.lockRepos()
		c.repos[root] = &r
		unlockRepos()
		store, err := c.localStore(r)
		if err != nil {
			return fail(ctx, resp, err)
		}
		// Bootstrap calls tree.init on every project open. Once the tree is mounted
		// (origin recorded and the one-time backup done), re-running the mount would
		// re-import git history for nothing; keep it a cheap idempotent check.
		prev, stateErr := bdynd.ReadOriginState(r)
		alreadyMounted := stateErr == nil && prev.BackupOnce && prev.Origin != ""
		mounted := bdynd.MountResult{
			Origin:            prev.Origin,
			BackupOnce:        prev.BackupOnce,
			BackupManifestOID: prev.BackupManifestOid,
		}
		if !alreadyMounted {
			mounted, err = bdynd.MountEngineeringTree(ctx, r, store)
			if err != nil {
				return fail(ctx, resp, err)
			}
		}
		backupOnce := mounted.BackupOnce
		timeline.DefaultJSONLogger("rpc").Log(ctx, timeline.LogEvent{
			Op:      "tree.init",
			Message: "engineering tree mounted",
			Fields: timeline.SafeLogFields{
				Origin:     mounted.Origin,
				Imported:   mounted.Imported,
				BackupOnce: &backupOnce,
			},
		})
		if len(mounted.ObjectIDs) > 0 {
			_ = c.afterLocalSnapshot(ctx, store, r, timeline.PendingSync{
				CommitID:  "backup-once",
				BlockID:   "backup-once",
				Branch:    "backup",
				ObjectIDs: mounted.ObjectIDs,
				RequestID: timeline.RequestID(ctx),
			})
		}
		resp.OK = true
		resp.Result = treeInitResult{
			Dir: r.Dir, Origin: mounted.Origin, BackupOnce: mounted.BackupOnce,
			BackupManifestOID: mounted.BackupManifestOID, Imported: mounted.Imported,
			AlreadyMounted: alreadyMounted,
		}
		return resp

	case "tree.status":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		st, err := c.repoStatus(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = st
		return resp

	case "tree.branches.pending":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.ensureRepo(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		store, err := c.localStore(*r)
		if err != nil {
			return fail(ctx, resp, err)
		}
		pending, err := bdynd.PendingGitBranchEvents(*r, store)
		if err != nil {
			return fail(ctx, resp, err)
		}
		items := make([]branchInfo, 0, len(pending))
		for _, ev := range pending {
			items = append(items, branchInfo{
				Branch:  ev.Branch,
				BaseSHA: ev.SHA,
				NodeID:  bdynd.GitBranchForkNodeID(ev.Branch, ev.SHA),
				TimeMs:  ev.TimeMs,
			})
		}
		resp.OK = true
		resp.Result = branchesPendingResult{Pending: items, CurrentBranch: currentGitBranch(*r)}
		return resp

	case "tree.branches.consume":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.ensureRepo(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		store, err := c.localStore(*r)
		if err != nil {
			return fail(ctx, resp, err)
		}
		forks, err := bdynd.ConsumeGitBranchEvents(ctx, *r, store)
		if err != nil {
			return fail(ctx, resp, err)
		}
		infos := make([]nodeInfo, 0, len(forks))
		for _, node := range forks {
			infos = append(infos, metaToInfo(node))
			c.enqueueNodeSync(ctx, *r, store, node, node.Branch)
		}
		resp.OK = true
		resp.Result = branchesConsumeResult{Forks: infos, Consumed: len(infos), CurrentBranch: currentGitBranch(*r)}
		return resp

	case "tree.add":
		var a addParams
		if err := decodeParams(req.Params, &a); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.repo(filepath.Clean(a.Root))
		if err != nil {
			return fail(ctx, resp, err)
		}
		paths := a.Paths
		if len(paths) == 0 {
			paths = []string{"."}
		}
		if err := bdynd.Add(*r, paths); err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = map[string]interface{}{"added": paths}
		return resp

	case "tree.snapshot":
		var p snapshotParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.snapshotTree(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.list":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.listNodes(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.sync":
		var p syncParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.syncTree(ctx, p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.manifest":
		var p manifestParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.treeManifest(p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.file":
		var p fileParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.treeFile(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.diff":
		var p diffParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.treeDiff(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.merge.plan":
		var p mergePlanParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.mergePlan(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.merge.apply":
		var p mergeApplyParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.mergeApply(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.increment":
		var p incrementParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.incrementTree(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.switch":
		var p switchParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.switchNode(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.restore.prepare":
		var p restorePrepareParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.prepareRestore(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.restore.commit":
		var p restoreFinalizeParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.commitRestore(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.restore.recover":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.recoverRestoreJournal(p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.restore.abort":
		var p restoreFinalizeParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		if err := c.abortRestore(p); err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = map[string]bool{"aborted": true}
		return resp

	case "tree.checkout":
		var p checkoutParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.currentCheckout(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "timeline.status":
		var p timelineStatusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		st, err := timelineStatusLocal(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = st
		return resp

	case "netdisk.audit":
		var p netdiskAuditParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskAudit(p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.status":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskStatus(p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.projects":
		var p netdiskProjectsParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskProjects(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.bind":
		var p netdiskBindParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskBind(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.pull":
		var p netdiskPullParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskPull(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.verify":
		var p netdiskVerifyParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskVerify(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.auth.begin":
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskBeginAuth(ctx)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.auth.poll":
		var p netdiskAuthPollParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		// Polling can finish the login and flush the queue in one call; that
		// tail is remote I/O and must not hold core.mu (see sync.flush).
		out, err := c.netdiskPollAuth(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.auth.import":
		var p netdiskAuthImportParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		unlock := c.lock()
		defer unlock()
		out, err := c.netdiskImportToken(ctx, p)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.sync.flush":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(ctx, resp, err)
		}
		// No core.mu: the same rule as backgroundFlush. Draining a queue is
		// remote I/O under transferMu, and holding the process-wide lock for it
		// froze every read behind it — an explicit 「立即同步」 of N objects made
		// netdisk.status time out for minutes, exactly while the user watched.
		out, err := c.flushNetdisk(ctx, p.Root)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "netdisk.ls", "netdisk.search", "netdisk.mkdir", "netdisk.rm", "netdisk.cp", "netdisk.mv":
		out, err := c.netdiskCmd(ctx, req.Method, req.Params)
		if err != nil {
			return fail(ctx, resp, err)
		}
		resp.OK = true
		resp.Result = out
		return resp

	default:
		return fail(ctx, resp, fmt.Errorf("unknown method %q", req.Method))
	}
}

// ---- 帧编解码 ----

func decodeParams(raw json.RawMessage, out interface{}) error {
	if len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

func fail(ctx context.Context, resp response, err error) response {
	timeline.DefaultJSONLogger("rpc").Log(ctx, timeline.LogEvent{
		Level:   timeline.LevelError,
		Op:      "rpc",
		Message: err.Error(),
	})
	resp.OK = false
	resp.Error = err.Error()
	return resp
}

func writeFrame(w io.Writer, payload []byte) error {
	if len(payload) > maxFrameBytes {
		return fmt.Errorf("frame too large: %d", len(payload))
	}
	hdr := make([]byte, 4)
	binary.BigEndian.PutUint32(hdr, uint32(len(payload)))
	if _, err := w.Write(hdr); err != nil {
		return err
	}
	_, err := w.Write(payload)
	return err
}

func readFrame(r io.Reader) ([]byte, error) {
	hdr := make([]byte, 4)
	if _, err := io.ReadFull(r, hdr); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr)
	if n == 0 || n > maxFrameBytes {
		return nil, fmt.Errorf("invalid frame size %d", n)
	}
	body := make([]byte, n)
	if _, err := io.ReadFull(r, body); err != nil {
		return nil, err
	}
	return body, nil
}

func serve(ctx context.Context, in io.Reader, out io.Writer) error {
	c := newCore()
	stopRetry := make(chan struct{})
	defer close(stopRetry)
	c.startSyncRetry(retryIntervalFromEnv(), stopRetry)
	for {
		body, err := readFrame(in)
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		var req request
		if err := json.Unmarshal(body, &req); err != nil {
			// 帧解析失败：回一条错误响应避免卡死
			_ = writeFrame(out, mustJSON(response{ID: "", OK: false, Error: "bad frame: " + err.Error()}))
			continue
		}
		resp := c.handle(ctx, req)
		_ = writeFrame(out, mustJSON(resp))
	}
}

func mustJSON(v interface{}) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"ok":false,"error":"marshal failed"}`)
	}
	return b
}

func main() {
	ctx := context.Background()
	if err := serve(ctx, os.Stdin, os.Stdout); err != nil {
		timeline.DefaultJSONLogger("rpc").Log(ctx, timeline.LogEvent{Level: timeline.LevelError, Op: "exit", Message: err.Error()})
		os.Exit(1)
	}
}

// ---- 小工具（自包含，不引 CLI）----

func baidundDefaultRemoteRoot(repoName string) string {
	return timeline.AppRepoRoot(repoName)
}

func bdyndBranch(r bdynd.Repo) string {
	if r.Config.DefaultBranch != "" {
		return r.Config.DefaultBranch
	}
	return "main"
}

// currentGitBranch prefers the branch real Git has checked out; a detached
// HEAD or non-Git project falls back to the configured default branch.
func currentGitBranch(r bdynd.Repo) string {
	if branch := bdynd.GitCurrentBranch(r.Root); branch != "" {
		return branch
	}
	return bdyndBranch(r)
}

func authorOf(r bdynd.Repo) string {
	_ = r
	return "bdy-core"
}

func (c *core) repoStatus(root string) (map[string]interface{}, error) {
	r, err := c.ensureRepo(root)
	if err != nil {
		return nil, err
	}
	st, err := bdynd.Status(*r)
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{
		"dir":        r.Dir,
		"root":       r.Root,
		"branch":     bdyndBranch(*r),
		"remoteRoot": r.Config.Remotes[bdynd.DefaultRemote],
		"added":      st.Added,
		"modified":   st.Modified,
		"deleted":    st.Deleted,
	}, nil
}
