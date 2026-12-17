package main

// 节点树与 Git 同步：打开/刷新时间线（以及宿主 watcher 的每次触发）都把
// 项目真实 Git 里时间线还不知道的提交补成节点。默认路径永远新增节点，
// 不合并、不改写已有节点；模型侧的 `tree.increment` 仍走它自己的锚点导入。

import (
	"context"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type syncParams struct {
	Root string `json:"root"`
}

type syncResult struct {
	Root string `json:"root"`
	// Git is false for a legacy/non-git project: nothing was synced.
	Git     bool `json:"git"`
	Changed bool `json:"changed"`
	Added   int  `json:"added"`
	// HookError reports a failed hook repair. The read still succeeds: the
	// refs backfill keeps the timeline correct without the hook queue.
	HookError string `json:"hookError,omitempty"`
}

// syncLocalTimeline is idempotent and cheap when nothing changed: hooks are
// re-armed (a user hook installed after ours would otherwise have replaced
// them), commits reachable from local branches but missing from the timeline
// are imported, and the hook event queues are consumed.
func (c *core) syncLocalTimeline(ctx context.Context, r bdynd.Repo, store *timeline.Store) (syncResult, error) {
	out := syncResult{Root: r.Root, Git: bdynd.HasGit(r.Root)}
	before, err := store.ListAllNodes()
	if err != nil {
		return out, err
	}
	if out.Git {
		if err := bdynd.InstallGitHooks(r.Root, r); err != nil {
			out.HookError = sanitizeErrorText(err.Error())
		}
		if _, err := bdynd.SyncGitHistory(ctx, r, store); err != nil {
			return out, err
		}
	}
	if err := c.consumeGitEvents(ctx, r, store); err != nil {
		return out, err
	}
	after, err := store.ListAllNodes()
	if err != nil {
		return out, err
	}
	out.Added = len(after) - len(before)
	out.Changed = out.Added > 0
	return out, nil
}

func (c *core) syncTree(ctx context.Context, root string) (syncResult, error) {
	r, err := c.ensureRepo(root)
	if err != nil {
		return syncResult{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return syncResult{}, err
	}
	return c.syncLocalTimeline(ctx, *r, store)
}
