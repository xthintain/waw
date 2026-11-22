package main

// 节点增量：把锚点节点之后真实 Git 提交导入时间线，锚点本身不移动，
// 新提交成为锚点的子节点（首个提交沿用其 Git 父节点，父节点缺失时挂锚点）。

import (
	"context"
	"fmt"
	"strings"

	"baiduyunStorage/internal/bdynd"
)

type incrementParams struct {
	Root     string `json:"root"`
	CommitID string `json:"commitId"`
	Ref      string `json:"ref,omitempty"`
}

type incrementResult struct {
	Imported int        `json:"imported"`
	Nodes    []nodeInfo `json:"nodes,omitempty"`
	Branch   string     `json:"branch"`
	Head     string     `json:"head,omitempty"`
}

func (c *core) incrementTree(ctx context.Context, p incrementParams) (incrementResult, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return incrementResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return incrementResult{}, err
	}
	if err := c.consumeGitEvents(ctx, *r, store); err != nil {
		return incrementResult{}, err
	}
	anchor, err := store.DB.NodeByID(p.CommitID)
	if err != nil {
		return incrementResult{}, err
	}
	if anchor.CommitID == "" {
		return incrementResult{}, fmt.Errorf("时间线节点 %q 不存在", p.CommitID)
	}
	if anchor.GitSHA == "" {
		return incrementResult{}, fmt.Errorf("节点 %q 没有 Git 锚点（快照时工作区不干净或项目未启用 Git），无法做节点增量；先做一次干净快照", p.CommitID)
	}
	ref := strings.TrimSpace(p.Ref)
	if ref == "" {
		ref = currentGitBranch(*r)
	}
	imported, nodes, err := bdynd.ImportGitCommitsAfter(ctx, *r, store, anchor.GitSHA, ref, anchor.CommitID)
	if err != nil {
		return incrementResult{}, err
	}
	infos := make([]nodeInfo, 0, len(nodes))
	for _, node := range nodes {
		c.enqueueNodeSync(ctx, *r, store, node, node.Branch)
		infos = append(infos, metaToInfo(node))
	}
	out := incrementResult{Imported: imported, Nodes: infos, Branch: ref}
	if head, err := store.DB.Ref("HEAD"); err == nil {
		out.Head = head
	}
	return out, nil
}
