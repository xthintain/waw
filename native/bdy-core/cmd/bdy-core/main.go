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
	"strings"
	"time"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
	"baiduyunStorage/internal/config"
)

const maxFrameBytes = 16 << 20

type request struct {
	ID     string          `json:"id"`
	Method string          `json:"method"`
	Token  string          `json:"token"`
	Params json.RawMessage `json:"params"`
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
	Dir string `json:"dir"`
}

type statusParams struct {
	Root string `json:"root"`
}
type addParams struct {
	Root  string   `json:"root"`
	Paths []string `json:"paths,omitempty"`
}

type snapshotParams struct {
	Root    string `json:"root"`
	Message string `json:"message"`
	// 归档到 bdynd timeline（真网盘）默认关闭；P0 先落本地
	Archive bool `json:"archive,omitempty"`
}

type snapshotResult struct {
	CommitID string   `json:"commitId"`
	ParentID string   `json:"parentId,omitempty"`
	Seq      uint64   `json:"seq"`
	Branch   string   `json:"branch"`
	Message  string   `json:"message"`
	Files    []string `json:"files,omitempty"`
}

type listResult struct {
	Nodes []nodeInfo `json:"nodes"`
}

type nodeInfo struct {
	CommitID string `json:"commitId"`
	ParentID string `json:"parentId,omitempty"`
	Branch   string `json:"branch"`
	Seq      uint64 `json:"seq"`
	Message  string `json:"message"`
	TimeMs   uint64 `json:"timeMs"`
}

type timelineStatusParams struct {
	Root string `json:"root"`
}

// ---- 服务 ----

// core 持有按 root 缓存的 bdynd.Repo，避免每次调用重复 Open。
type core struct {
	creds    config.Config
	mu        chan struct{} // 1 个并发槽，串行化写操作
	repos     map[string]*bdynd.Repo
}

func newCore() *core {
	c := &core{
		mu:    make(chan struct{}, 1),
		repos: make(map[string]*bdynd.Repo),
	}
	return c
}

func (c *core) loadConfig() (config.Config, error) {
	if c.creds.AccessToken != "" {
		return c.creds, nil
	}
	cfg, err := config.LoadActive()
	if err != nil {
		return config.Config{}, err
	}
	c.creds = cfg
	return cfg, nil
}

func (c *core) repo(root string) (*bdynd.Repo, error) {
	if r, ok := c.repos[root]; ok {
		return r, nil
	}
	r, err := bdynd.Open(root)
	if err != nil {
		return nil, err
	}
	c.repos[root] = &r
	return &r, nil
}

func (c *core) lock() func() {
	c.mu <- struct{}{}
	return func() { <-c.mu }
}

func (c *core) handle(ctx context.Context, req request) response {
	resp := response{ID: req.ID}
	switch req.Method {
	case "ping":
		resp.OK = true
		resp.Result = map[string]interface{}{"pong": time.Now().UnixMilli()}
		return resp

	case "tree.init":
		var p treeInitParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(resp, err)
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
			return fail(resp, err)
		}
		c.repos[root] = &r
		resp.OK = true
		resp.Result = treeInitResult{Dir: r.Dir}
		return resp

	case "tree.status":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(resp, err)
		}
		unlock := c.lock()
		defer unlock()
		st, err := c.repoStatus(p.Root)
		if err != nil {
			return fail(resp, err)
		}
		resp.OK = true
		resp.Result = st
		return resp
	case "tree.add":
		var a addParams
		if err := decodeParams(req.Params, &a); err != nil {
			return fail(resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.repo(filepath.Clean(a.Root))
		if err != nil {
			return fail(resp, err)
		}
		paths := a.Paths
		if len(paths) == 0 {
			paths = []string{"."}
		}
		if err := bdynd.Add(*r, paths); err != nil {
			return fail(resp, err)
		}
		resp.OK = true
		resp.Result = map[string]interface{}{"added": paths}
		return resp

	case "tree.snapshot":
		var p snapshotParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.repo(p.Root)
		if err != nil {
			return fail(resp, err)
		}
		commit, err := bdynd.Commit(*r, bdynd.CommitOptions{Message: p.Message})
		if err != nil {
			return fail(resp, err)
		}
		out := snapshotResult{
			CommitID: commit.OID,
			ParentID: commit.Parent,
			Branch:   bdyndBranch(*r),
			Message:  commit.Message,
		}
		if p.Archive {
			out.Seq, out.Files, err = c.archiveNode(ctx, *r, commit)
			if err != nil {
				return fail(resp, err)
			}
		}
		resp.OK = true
		resp.Result = out
		return resp

	case "tree.list":
		var p statusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(resp, err)
		}
		unlock := c.lock()
		defer unlock()
		r, err := c.repo(p.Root)
		if err != nil {
			return fail(resp, err)
		}
		logs, err := bdynd.Log(*r, bdynd.LogOptions{Limit: 500})
		if err != nil {
			return fail(resp, err)
		}
		nodes := make([]nodeInfo, 0, len(logs))
		// Log 新->旧；反转为旧->新，seq 递增
		for i := len(logs) - 1; i >= 0; i-- {
			it := logs[i]
			nodes = append(nodes, nodeInfo{
				CommitID: it.OID,
				ParentID: it.Parent,
				Branch:   bdyndBranch(*r),
				Seq:      uint64(len(nodes) + 1),
				Message:  it.Message,
				TimeMs:   uint64(it.Time.UnixMilli()),
			})
		}
		resp.OK = true
		resp.Result = listResult{Nodes: nodes}
		return resp

	case "timeline.status":
		var p timelineStatusParams
		if err := decodeParams(req.Params, &p); err != nil {
			return fail(resp, err)
		}
		cfg, err := c.loadConfig()
		if err != nil {
			return fail(resp, err)
		}
		st, err := timelineStatus(p.Root, cfg)
		if err != nil {
			return fail(resp, err)
		}
		resp.OK = true
		resp.Result = st
		return resp

	default:
		return fail(resp, fmt.Errorf("unknown method %q", req.Method))
	}
}

// archiveNode：把刚生成的 commit 作为 NodeMeta + delta 落 timeline Store。
func (c *core) archiveNode(ctx context.Context, r bdynd.Repo, commit bdynd.CommitObject) (uint64, []string, error) {
	cfg, err := c.loadConfig()
	if err != nil {
		return 0, nil, err
	}
	root := r.Root
	remoteRoot := r.Config.Remotes[bdynd.DefaultRemote]
	if remoteRoot == "" {
		remoteRoot = baidundDefaultRemoteRoot(filepath.Base(root))
	}
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	remote := timeline.NewRemoteLayout(remoteRoot)
	transfer := timeline.BaiduTransfer{Client: baidu.NewClient(cfg)}
	store, err := timeline.NewStore(
		filepath.Join(r.Dir, "timeline", "index.sqlite"),
		layout, remote, transfer, timeline.DefaultConfig(),
	)
	if err != nil {
		return 0, nil, err
	}
	defer store.Close()

	// 生成 delta：P0 简化为全量 upsert 一次（对象级复用由 bdynd 完成）
	ops, refs, err := buildFullDelta(r)
	if err != nil {
		return 0, nil, err
	}
	lastSeq, err := store.LastNodeSeq(bdyndBranch(r))
	if err != nil {
		return 0, nil, err
	}
	seq := lastSeq + 1
	node := timeline.NodeMeta{
		CommitID:    commit.OID,
		ParentID:    commit.Parent,
		Branch:      bdyndBranch(r),
		Seq:         seq,
		Author:      authorOf(r),
		TimestampMs: uint64(commit.Time.UnixMilli()),
		Message:     commit.Message,
	}
	if _, err := store.FlushNode(ctx, node, ops, refs); err != nil {
		return 0, nil, err
	}
	// 达到段阈值时构建 segment 并上传（远端写入采用「先块后索引后 ref」安全序）
	if seq%uint64(timeline.DefaultSegmentSize) == 0 {
		if err := maybeBuildAndUploadSegment(ctx, store, bdyndBranch(r)); err != nil {
			return 0, nil, err
		}
	}
	_ = store.UpdateRef(ctx, bdyndBranch(r), commit.OID)
	files := make([]string, 0, len(ops))
	for _, op := range ops {
		files = append(files, op.Path)
	}
	return seq, files, nil
}

// ---- 帧编解码 ----

func decodeParams(raw json.RawMessage, out interface{}) error {
	if len(raw) == 0 {
		return nil
	}
	return json.Unmarshal(raw, out)
}

func fail(resp response, err error) response {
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
		fmt.Fprintln(os.Stderr, "bdy-core:", err)
		os.Exit(1)
	}
}

// ---- 小工具（自包含，不引 CLI）----

func baidundDefaultRemoteRoot(repoName string) string {
	repoName = strings.Trim(strings.TrimSpace(repoName), "/")
	return "/apps/baiduyunStorage/nd/repos/" + repoName
}

func bdyndBranch(r bdynd.Repo) string {
	if r.Config.DefaultBranch != "" {
		return r.Config.DefaultBranch
	}
	return "main"
}

func authorOf(r bdynd.Repo) string {
	// P0：不依赖 git 环境，统一作者
	_ = r
	return "bdy-core"
}

func (c *core) repoStatus(root string) (map[string]interface{}, error) {
	r, err := c.repo(root)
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

// buildFullDelta：P0 简化为把工作区所有跟踪文件作为 upsert delta 输出。
func buildFullDelta(r bdynd.Repo) ([]timeline.DeltaOp, []timeline.ObjectRef, error) {
	_ = r
	// 占位：bdynd 已按 SHA-256 内容寻址对象复用；此处先返回空 delta，
	// 待 P1 接 bdynd 文件遍历与 tree 展开时补全。
	return nil, nil, nil
}

func maybeBuildAndUploadSegment(ctx context.Context, store *timeline.Store, branch string) error {
	pending, err := store.DB.BlocksByState(timeline.StatePending)
	if err != nil {
		return err
	}
	if len(pending) == 0 {
		return nil
	}
	// P0：先只确认 pending 存在；真正的 segment 组装在 P1 接 timeline Flush 语义。
	_ = ctx
	_ = branch
	return nil
}

func timelineStatus(root string, cfg config.Config) (map[string]interface{}, error) {
	r, err := bdynd.Open(root)
	if err != nil {
		return nil, err
	}
	remoteRoot := r.Config.Remotes[bdynd.DefaultRemote]
	if remoteRoot == "" {
		remoteRoot = baidundDefaultRemoteRoot(filepath.Base(r.Root))
	}
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	remote := timeline.NewRemoteLayout(remoteRoot)
	transfer := timeline.BaiduTransfer{Client: baidu.NewClient(cfg)}
	store, err := timeline.NewStore(
		filepath.Join(r.Dir, "timeline", "index.sqlite"),
		layout, remote, transfer, timeline.DefaultConfig(),
	)
	if err != nil {
		return nil, err
	}
	defer store.Close()
	return store.Status(context.Background())
}
