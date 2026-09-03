package main

import (
	"context"
	"encoding/json"
	"path/filepath"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type switchParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
}

type checkoutParams struct {
	Root string `json:"root"`
}

func (c *core) ensureRepo(root string) (*bdynd.Repo, error) {
	root = filepath.Clean(root)
	r, err := c.repo(root)
	if err == nil {
		return r, nil
	}
	created, err := bdynd.Init(root, bdynd.InitOptions{
		RemoteName: bdynd.DefaultRemote,
		RemoteRoot: baidundDefaultRemoteRoot(filepath.Base(root)),
	})
	if err != nil {
		return nil, err
	}
	c.repos[root] = &created
	return &created, nil
}

func metaToInfo(n timeline.NodeMeta) nodeInfo {
	parent := n.ParentID
	return nodeInfo{
		CommitID: n.CommitID,
		ParentID: parent,
		Branch:   n.Branch,
		Seq:      n.Seq,
		Message:  n.Message,
		TimeMs:   n.TimestampMs,
	}
}

func (c *core) listNodes(root string) (listResult, error) {
	r, err := c.ensureRepo(root)
	if err != nil {
		return listResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return listResult{}, err
	}
	defer store.Close()
	nodes, err := store.ListAllNodes()
	if err != nil {
		return listResult{}, err
	}
	out := make([]nodeInfo, 0, len(nodes))
	for _, n := range nodes {
		out = append(out, metaToInfo(n))
	}
	return listResult{Nodes: out}, nil
}

func (c *core) snapshotTree(ctx context.Context, p snapshotParams) (snapshotResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return snapshotResult{}, err
	}
	if err := bdynd.Add(*r, []string{"."}); err != nil {
		return snapshotResult{}, err
	}
	commit, err := bdynd.Commit(*r, bdynd.CommitOptions{Message: p.Message})
	if err != nil {
		return snapshotResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return snapshotResult{}, err
	}
	defer store.Close()

	existing, err := store.ListAllNodes()
	if err != nil {
		return snapshotResult{}, err
	}
	latest := timeline.LatestNode(existing)
	parentID := p.ParentID
	if parentID == "" {
		parentID = commit.Parent
	}
	var parentMeta *timeline.NodeMeta
	for i := range existing {
		if existing[i].CommitID == parentID {
			parentMeta = &existing[i]
			break
		}
	}
	branch := bdyndBranch(*r)
	if parentMeta != nil {
		branch = parentMeta.Branch
	}
	forked := timeline.MustFork(parentMeta, latest)
	if forked && parentMeta != nil {
		branch = timeline.ForkBranchName(p.Message, parentMeta.CommitID)
	}
	seq, err := store.LastNodeSeq(branch)
	if err != nil {
		return snapshotResult{}, err
	}
	seq++

	node := timeline.NodeMeta{
		CommitID:    commit.OID,
		ParentID:    parentID,
		Branch:      branch,
		Seq:         seq,
		Author:      authorOf(*r),
		TimestampMs: uint64(commit.Time.UnixMilli()),
		Message:     commit.Message,
	}
	if err := store.AppendNode(ctx, node); err != nil {
		return snapshotResult{}, err
	}
	blockID := "node-" + node.CommitID
	var ops []timeline.DeltaOp
	var refs []timeline.ObjectRef
	if len(p.Conversation) > 0 && string(p.Conversation) != "null" {
		ref, err := store.WriteConversationBlob(p.Conversation, blockID)
		if err != nil {
			return snapshotResult{}, err
		}
		ops = append(ops, timeline.ConversationOp(ref.ObjectID))
		refs = append(refs, ref)
	}
	if _, err := store.FlushNode(ctx, node, ops, refs); err != nil {
		return snapshotResult{}, err
	}
	if err := store.UpdateRef(ctx, branch, node.CommitID); err != nil {
		return snapshotResult{}, err
	}
	if err := store.UpdateRef(ctx, "HEAD", node.CommitID); err != nil {
		return snapshotResult{}, err
	}
	files := make([]string, 0, len(ops))
	for _, op := range ops {
		files = append(files, op.Path)
	}
	oids := make([]string, 0, len(refs))
	for _, ref := range refs {
		oids = append(oids, ref.ObjectID)
	}
	sync := c.afterLocalSnapshot(ctx, store, *r, timeline.PendingSync{
		CommitID:  node.CommitID,
		BlockID:   blockID,
		Branch:    node.Branch,
		ObjectIDs: oids,
	})
	return snapshotResult{
		CommitID: node.CommitID,
		ParentID: node.ParentID,
		Seq:      node.Seq,
		Branch:   node.Branch,
		Message:  node.Message,
		Files:    files,
		Forked:   forked,
		Sync:     sync,
	}, nil
}

func (c *core) switchNode(ctx context.Context, p switchParams) (map[string]interface{}, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return nil, err
	}
	if !bdynd.LooksLikeWawMonorepo(r.Root) {
		if err := bdynd.Checkout(*r, p.CommitID); err != nil {
			return nil, err
		}
	}
	if err := bdynd.UpdateHead(*r, p.CommitID); err != nil {
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	defer store.Close()
	if err := store.UpdateRef(ctx, "HEAD", p.CommitID); err != nil {
		return nil, err
	}
	conv, err := store.LoadConversationJSON(p.CommitID)
	if err != nil {
		return nil, err
	}
	out := map[string]interface{}{
		"commitId": p.CommitID,
	}
	if len(conv) > 0 {
		var raw json.RawMessage = conv
		out["conversation"] = raw
	}
	return out, nil
}

func (c *core) currentCheckout(root string) (map[string]interface{}, error) {
	r, err := c.ensureRepo(root)
	if err != nil {
		return nil, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	defer store.Close()
	id, err := store.DB.Ref("HEAD")
	if err != nil {
		id = ""
	}
	if id == "" {
		head, _ := bdynd.HeadCommit(*r)
		id = head
	}
	return map[string]interface{}{"commitId": id}, nil
}

func timelineStatusLocal(root string) (map[string]interface{}, error) {
	r, err := bdynd.Open(root)
	if err != nil {
		return nil, err
	}
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	store, err := timeline.NewStore(
		filepath.Join(r.Dir, "timeline", "index.sqlite"),
		layout, timeline.NewRemoteLayout(timeline.AppRepoRoot(filepath.Base(r.Root))), nil, timeline.DefaultConfig(),
	)
	if err != nil {
		return nil, err
	}
	defer store.Close()
	return store.Status(context.Background())
}

