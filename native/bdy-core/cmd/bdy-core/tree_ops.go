package main

import (
	"context"
	"encoding/json"
	"fmt"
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
	unlock := c.lockRepos()
	c.repos[root] = &created
	unlock()
	return &created, nil
}

// consumeGitEvents imports real external Git commits before a tree operation
// reads or writes the local timeline. It is local-only and idempotent.
func (c *core) consumeGitEvents(ctx context.Context, r bdynd.Repo, store *timeline.Store) error {
	existing, err := store.ListAllNodes()
	if err != nil {
		return err
	}
	known := map[string]struct{}{}
	for _, node := range existing {
		if node.GitSHA != "" {
			known[node.GitSHA] = struct{}{}
		}
	}
	consumed, err := bdynd.ConsumeGitCommitEvents(ctx, r, store)
	if err != nil {
		return err
	}
	if consumed > 0 {
		events, err := bdynd.ReadGitCommitEvents(r)
		if err != nil {
			return err
		}
		for _, event := range events {
			if _, exists := known[event.SHA]; exists {
				continue
			}
			node, err := store.DB.GitNodeByGitSHA(event.SHA)
			if err != nil {
				return err
			}
			if node.GitSHA == "" {
				continue
			}
			c.enqueueNodeSync(ctx, r, store, node, "git/"+node.Branch)
		}
	}
	// Git branch creation is recorded by the reference-transaction hook and
	// turned into a fork node here, so every later tree op sees it.
	forks, err := bdynd.ConsumeGitBranchEvents(ctx, r, store)
	if err != nil {
		return err
	}
	for _, node := range forks {
		c.enqueueNodeSync(ctx, r, store, node, node.Branch)
	}
	return nil
}

// enqueueNodeSync is a best-effort netdisk upload of one node's objects. The
// local node is already durable; a missing login only leaves it queued.
func (c *core) enqueueNodeSync(ctx context.Context, r bdynd.Repo, store *timeline.Store, node timeline.NodeMeta, syncBranch string) {
	objects, err := store.DB.ObjectsForBlock("node-" + node.CommitID)
	if err != nil {
		return
	}
	oids := make([]string, 0, len(objects))
	for _, object := range objects {
		oids = append(oids, object.ObjectID)
	}
	if len(oids) == 0 {
		return
	}
	_ = c.afterLocalSnapshot(ctx, store, r, timeline.PendingSync{
		CommitID:  node.CommitID,
		BlockID:   "node-" + node.CommitID,
		Branch:    syncBranch,
		ObjectIDs: oids,
		RequestID: timeline.RequestID(ctx),
	})
}

// pickSnapshotParent decides which node a snapshot belongs to when the caller
// named none.
//
// HEAD first: restoring an old node moves the HEAD ref there, and continuing
// from a restored node must fork. Otherwise continue at the newest node on the
// real Git branch — the branch ref may lag behind (a pull imports the branch
// index before the published tip list catches up), and a default snapshot must
// not silently fork because of that. A branch with no native node yet falls
// back to the nearest native anchor in real Git history, then to bdynd's own
// commit parent. Empty means the snapshot starts a new line.
func pickSnapshotParent(r bdynd.Repo, store *timeline.Store, existing []timeline.NodeMeta, commit bdynd.CommitObject, branch string) string {
	byID := make(map[string]timeline.NodeMeta, len(existing))
	for _, n := range existing {
		byID[n.CommitID] = n
	}
	if id, err := store.DB.Ref("HEAD"); err == nil && id != "" {
		if n, ok := byID[id]; ok && n.Branch == branch {
			return id
		}
	}
	onBranch := make([]timeline.NodeMeta, 0, len(existing))
	for _, n := range existing {
		if n.IsNative() && n.Branch == branch {
			onBranch = append(onBranch, n)
		}
	}
	if latest := timeline.LatestNode(onBranch); latest != nil {
		return latest.CommitID
	}
	if head := bdynd.GitHeadSHA(r.Root); head != "" {
		bySHA := make(map[string]string, len(existing))
		bestTimestamps := make(map[string]uint64, len(existing))
		for _, n := range existing {
			if !n.IsNative() || n.GitSHA == "" {
				continue
			}
			if prev, ok := bestTimestamps[n.GitSHA]; !ok || n.TimestampMs >= prev {
				bySHA[n.GitSHA] = n.CommitID
				bestTimestamps[n.GitSHA] = n.TimestampMs
			}
		}
		for _, sha := range bdynd.GitAncestorSHAs(r.Root, head, 5000) {
			if id, ok := bySHA[sha]; ok {
				return id
			}
		}
	}
	if commit.Parent != "" {
		if n, ok := byID[commit.Parent]; ok && n.Branch == branch {
			return n.CommitID
		}
	}
	return ""
}

func metaToInfo(n timeline.NodeMeta) nodeInfo {
	return nodeInfo{
		CommitID:      n.CommitID,
		ParentID:      n.ParentID,
		Branch:        n.Branch,
		Seq:           n.Seq,
		Message:       n.Message,
		TimeMs:        n.TimestampMs,
		GitSHA:        n.GitSHA,
		GitParentSHA:  n.GitParentSHA,
		ManifestOID:   n.ManifestOID,
		FormatVersion: n.FormatVersion,
		Kind:          n.Kind,
		MergeSources:  n.MergeSources,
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
	// A read is the natural place to catch up with Git: it runs whenever the
	// timeline is opened or refreshed, so a commit made while the host was not
	// watching still shows up as a node.
	if _, err := c.syncLocalTimeline(context.Background(), *r, store); err != nil {
		return listResult{}, err
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		return listResult{}, err
	}
	if err := store.DB.AttachMergeSources(nodes); err != nil {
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
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return snapshotResult{}, err
	}

	manifestRef, manifestRefs, err := bdynd.CaptureWorkingTreeManifest(*r, store)
	if err != nil {
		return snapshotResult{}, err
	}

	existing, err := store.ListAllNodes()
	if err != nil {
		return snapshotResult{}, err
	}
	branch := bdynd.GitCurrentBranch(r.Root)
	if branch == "" {
		branch = bdyndBranch(*r)
	}
	explicitParent := p.ParentID != ""
	parentID := p.ParentID
	if !explicitParent {
		parentID = pickSnapshotParent(*r, store, existing, commit, branch)
	}
	var parentMeta *timeline.NodeMeta
	for i := range existing {
		if existing[i].CommitID == parentID {
			parentMeta = &existing[i]
			break
		}
	}
	if explicitParent && parentMeta != nil {
		// An explicit parent from another branch keeps the snapshot on that
		// line; fork detection below then opens a new branch for it. An
		// automatic parent never re-targets the branch: the working tree is
		// on the real Git branch, whatever line the anchor lives on.
		branch = parentMeta.Branch
	}
	latestOnBranch, err := store.LatestNativeNodeOnBranch(branch)
	if err != nil {
		return snapshotResult{}, err
	}
	forked := timeline.MustFork(parentMeta, latestOnBranch)
	if forked && parentMeta != nil {
		branch = timeline.ForkBranchName(p.Message, parentMeta.CommitID)
	}
	seq, err := store.LastNodeSeq(branch)
	if err != nil {
		return snapshotResult{}, err
	}
	node := timeline.NodeMeta{
		CommitID:      commit.OID,
		ParentID:      parentID,
		Branch:        branch,
		Seq:           seq + 1,
		Author:        authorOf(*r),
		TimestampMs:   uint64(commit.Time.UnixMilli()),
		Message:       commit.Message,
		ManifestOID:   manifestRef.ObjectID,
		FormatVersion: 1,
		Kind:          timeline.NodeKindNative,
	}
	// A clean Git worktree gives this legacy snapshot a stable, real-Git anchor.
	// Dirty/non-Git projects remain fully supported as legacy timeline nodes.
	if info, err := bdynd.ReadGitCommitInfo(r.Root); err == nil {
		node.GitSHA = info.SHA
		node.GitParentSHA = info.ParentSHA
	}
	if err := store.AppendNode(ctx, node); err != nil {
		return snapshotResult{}, err
	}
	blockID := "node-" + node.CommitID
	for _, ref := range manifestRefs {
		if err := store.DB.RecordObject(ref, blockID); err != nil {
			return snapshotResult{}, err
		}
	}
	var ops []timeline.DeltaOp
	refs := append([]timeline.ObjectRef(nil), manifestRefs...)
	conversation := p.Conversation
	if len(conversation) == 0 || string(conversation) == "null" {
		conversation = json.RawMessage(`{"llmMessages":[],"uiMessages":[],"checkpoint":null}`)
	}
	ref, err := store.WriteConversationBlob(conversation, blockID)
	if err != nil {
		return snapshotResult{}, err
	}
	ops = append(ops, timeline.ConversationOp(ref.ObjectID))
	refs = append(refs, ref)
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
	store.Log.Log(ctx, timeline.LogEvent{Op: "snapshot.local.done", BlockID: blockID, Message: "node and conversation persisted locally"})
	sync := c.afterLocalSnapshot(ctx, store, *r, timeline.PendingSync{
		CommitID:  node.CommitID,
		BlockID:   blockID,
		Branch:    node.Branch,
		ObjectIDs: oids,
		RequestID: timeline.RequestID(ctx),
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
	store, err := c.localStore(*r)
	if err != nil {
		return nil, err
	}
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return nil, err
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		return nil, err
	}
	var node *timeline.NodeMeta
	for i := range nodes {
		if nodes[i].CommitID == p.CommitID {
			node = &nodes[i]
			break
		}
	}
	if node == nil {
		return nil, fmt.Errorf("timeline node %q not found", p.CommitID)
	}

	store.Transfer = c.liveTransfer()
	var conv []byte
	worktreePath := r.Root
	if node.IsGitCommit() {
		path, err := bdynd.ResolveGitWorktree(*r, node.GitSHA, node.Branch)
		if err != nil {
			return nil, err
		}
		worktreePath = path
		conv, err = store.LoadConversationJSON(p.CommitID)
		if err != nil {
			return nil, err
		}
	} else if node.ManifestOID != "" {
		if bdynd.LooksLikeWawMonorepo(r.Root) {
			return nil, fmt.Errorf("refusing to restore the running WAW monorepo in place; use an isolated worktree")
		}
		if err := bdynd.RestoreWorkingTreeManifest(ctx, *r, store, node.ManifestOID); err != nil {
			return nil, err
		}
		conv, err = store.LoadConversationJSONEnsured(ctx, p.CommitID)
		if err != nil {
			return nil, err
		}
	} else {
		if !bdynd.LooksLikeWawMonorepo(r.Root) {
			if err := bdynd.Checkout(*r, p.CommitID); err != nil {
				return nil, err
			}
		}
		conv, err = store.LoadConversationJSONEnsured(ctx, p.CommitID)
		if err != nil {
			return nil, err
		}
	}

	// Advance checkout state only after the file and conversation payloads have
	// been restored and verified successfully. Git nodes have a git:<sha> ID,
	// not a legacy bdynd commit object, so never place them in bdynd's HEAD.
	if node.GitSHA == "" {
		if err := bdynd.UpdateHead(*r, p.CommitID); err != nil {
			return nil, err
		}
	}
	if err := store.UpdateRef(ctx, "HEAD", p.CommitID); err != nil {
		return nil, err
	}
	out := map[string]interface{}{"commitId": p.CommitID, "worktreePath": worktreePath, "kind": node.Kind}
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
	if err := c.consumeGitEvents(context.Background(), *r, store); err != nil {
		return nil, err
	}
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
