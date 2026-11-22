package main

import (
	"context"
	"fmt"
	"path"
	"sort"
	"strings"
	"time"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type netdiskPullParams struct {
	Root   string `json:"root"`
	DryRun bool   `json:"dryRun,omitempty"`
}

type pullBranch struct {
	Ref           string `json:"ref"`
	Branch        string `json:"branch"`
	Action        string `json:"action"`
	LocalTip      string `json:"localTip,omitempty"`
	RemoteTip     string `json:"remoteTip,omitempty"`
	ImportedNodes int    `json:"importedNodes"`
	KeptAs        string `json:"keptAs,omitempty"`
}

type pullReport struct {
	ProjectID        string       `json:"projectId,omitempty"`
	ProjectName      string       `json:"projectName,omitempty"`
	Adopted          bool         `json:"adopted,omitempty"`
	RemoteRoot       string       `json:"remoteRoot"`
	Branches         []pullBranch `json:"branches"`
	NodesImported    int          `json:"nodesImported"`
	BlocksDownloaded int          `json:"blocksDownloaded"`
	DryRun           bool         `json:"dryRun,omitempty"`
	Warnings         []string     `json:"warnings"`
}

// netdiskPull imports remote branches into the local timeline.
//
// Policy (user-chosen): fill in what is missing and keep both sides. A local
// branch whose tip is an ancestor of the remote tip is fast-forwarded; if the
// two sides diverged, the remote tip is imported under a new pull/<branch>-<id>
// branch and the local branch is left untouched. Local-only branches are never
// deleted, and the working tree is never modified.
func (c *core) netdiskPull(ctx context.Context, p netdiskPullParams) (pullReport, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return pullReport{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return pullReport{}, err
	}
	xfer := c.liveTransfer()
	if xfer == nil {
		return pullReport{}, errNetdisk("waiting for netdisk credentials")
	}
	remoteRoot := c.remoteRootOf(*r)
	layout := timeline.NewRemoteLayout(remoteRoot)
	report := pullReport{RemoteRoot: remoteRoot, Branches: []pullBranch{}, DryRun: p.DryRun, Warnings: []string{}}

	project, exists, err := bdynd.ReadRemoteProject(ctx, xfer, remoteRoot)
	if err != nil {
		return pullReport{}, err
	}
	if !exists {
		hasData, err := bdynd.RemoteRepoHasData(ctx, xfer, remoteRoot)
		if err != nil {
			return pullReport{}, err
		}
		if hasData {
			return pullReport{}, fmt.Errorf("远端仓库缺少项目身份，请在 设置 → 百度网盘 → 选择远端项目 里显式绑定")
		}
		report.ProjectName = r.Config.ProjectName
		report.ProjectID = r.Config.ProjectID
		return report, nil
	}
	report.ProjectID = project.ProjectID
	report.ProjectName = project.Name
	if r.Config.ProjectID == "" {
		hasData, err := bdynd.RemoteRepoHasData(ctx, xfer, remoteRoot)
		if err != nil {
			return pullReport{}, err
		}
		if hasData {
			return pullReport{}, fmt.Errorf("本地尚未绑定这个远端项目，请先在 设置 → 百度网盘 → 选择远端项目 里绑定后再拉取")
		}
		if !p.DryRun {
			if err := c.bindLocal(r, remoteRoot, project.ProjectID, project.Name); err != nil {
				return pullReport{}, err
			}
			report.Adopted = true
		}
	} else if r.Config.ProjectID != project.ProjectID {
		return pullReport{}, fmt.Errorf("本地绑定的项目（%s）与远端身份（%s）不一致，请重新绑定", r.Config.ProjectID, project.ProjectID)
	}

	// The store gets the transfer for this pull only; refs are written through
	// DB.UpdateRef below so a pull never pushes anything back.
	prev := store.Transfer
	store.Transfer = xfer
	defer func() { store.Transfer = prev }()

	tips := remoteRefTips(ctx, xfer, layout, &report.Warnings)
	refs := make([]string, 0, len(tips))
	for ref := range tips {
		refs = append(refs, ref)
	}
	sort.Strings(refs)

	for _, ref := range refs {
		remoteTip := tips[ref]
		branch := timeline.BranchNameOfRef(ref)
		localTip, err := store.DB.Ref(ref)
		if err != nil {
			return report, err
		}
		entry := pullBranch{Ref: ref, Branch: branch, LocalTip: localTip, RemoteTip: remoteTip}
		if localTip == remoteTip && localTip != "" {
			entry.Action = "up_to_date"
			report.Branches = append(report.Branches, entry)
			continue
		}

		entries, err := remoteBranchEntries(ctx, xfer, store, layout, ref, branch, &report.Warnings)
		if err != nil {
			return report, err
		}
		parents := make(map[string]string, len(entries))
		for _, e := range entries {
			parents[e.NodeID] = e.ParentID
		}

		action := "new"
		imported := 0
		downloaded := 0
		targetBranch := branch
		keptAs := ""
		switch {
		case localTip == "":
			action = "new"
		case remoteChainHas(parents, localTip, remoteTip):
			action = "fast_forward"
		case localTip == remoteTip:
			action = "up_to_date"
		default:
			action = "diverged"
			keptAs = uniquePullBranch(store, ref, remoteTip)
			targetBranch = keptAs
		}
		if action == "up_to_date" {
			report.Branches = append(report.Branches, entry)
			continue
		}
		if !p.DryRun {
			n, d, err := importPullEntries(ctx, store, layout, entries, targetBranch)
			if err != nil {
				return report, fmt.Errorf("拉取 %s 失败：%w", ref, err)
			}
			imported, downloaded = n, d
		} else {
			for _, e := range entries {
				if node, err := store.DB.NodeByID(e.NodeID); err == nil && node.CommitID == "" {
					imported++
				}
			}
		}
		if !p.DryRun {
			refToWrite := ref
			if keptAs != "" {
				refToWrite = keptAs
			}
			if err := store.DB.UpdateRef(refToWrite, remoteTip, time.Now().UnixMilli()); err != nil {
				return report, err
			}
		}
		entry.Action = action
		entry.ImportedNodes = imported
		entry.KeptAs = keptAs
		report.Branches = append(report.Branches, entry)
		report.NodesImported += imported
		report.BlocksDownloaded += downloaded
	}
	return report, nil
}

// remoteRefTips returns ref->tip, preferring the published branch list and
// falling back to the refs directory for legacy repositories.
func remoteRefTips(ctx context.Context, xfer timeline.RemoteTransfer, layout timeline.RemoteLayout, warnings *[]string) map[string]string {
	out := map[string]string{}
	if exists, err := xfer.Exists(ctx, layout.BranchesListPath()); err == nil && exists {
		if data, err := timeline.DownloadRemoteTemp(ctx, xfer, layout.BranchesListPath()); err == nil {
			if list, err := timeline.ParseBranchList(data); err == nil {
				for _, branch := range list.Branches {
					if branch.Ref != "" && branch.Tip != "" {
						out[branch.Ref] = branch.Tip
					}
				}
			} else {
				*warnings = append(*warnings, "远端分支清单损坏，改用 refs 目录")
			}
		}
	}
	if len(out) > 0 {
		return out
	}
	files, err := xfer.ListFiles(ctx, layout.RefsDir()+"/heads")
	if err != nil {
		return out
	}
	prefix := layout.RefsDir() + "/heads/"
	for _, file := range files {
		if !strings.HasPrefix(file, prefix) || !strings.HasSuffix(file, ".json") {
			continue
		}
		data, err := timeline.DownloadRemoteTemp(ctx, xfer, file)
		if err != nil {
			continue
		}
		ref, err := timeline.ParseRefFile(data)
		if err != nil || ref.NodeID == "" {
			continue
		}
		name := strings.TrimSuffix(path.Base(file), ".json")
		if ref.Ref != "" {
			name = ref.Ref
		} else {
			name = timeline.DecodeBranchFileName(name)
		}
		out[name] = ref.NodeID
	}
	return out
}

// remoteBranchEntries returns the node metadata for one remote branch: the
// published index when present, otherwise headers parsed out of every archive
// block (legacy repositories).
func remoteBranchEntries(
	ctx context.Context,
	xfer timeline.RemoteTransfer,
	store *timeline.Store,
	layout timeline.RemoteLayout,
	ref, branch string,
	warnings *[]string,
) ([]timeline.BranchIndexEntry, error) {
	if exists, err := xfer.Exists(ctx, layout.TimelinePath(ref)); err == nil && exists {
		data, err := timeline.DownloadRemoteTemp(ctx, xfer, layout.TimelinePath(ref))
		if err != nil {
			return nil, err
		}
		idx, err := timeline.ParseBranchIndex(data)
		if err == nil {
			return idx.Nodes, nil
		}
		*warnings = append(*warnings, fmt.Sprintf("%s 的分支索引不可用（%v），改为解析块头", ref, err))
	}
	entries, err := legacyBranchEntries(ctx, xfer, layout, branch)
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		*warnings = append(*warnings, fmt.Sprintf("%s 在远端没有可用节点索引", ref))
	}
	return entries, nil
}

func legacyBranchEntries(ctx context.Context, xfer timeline.RemoteTransfer, layout timeline.RemoteLayout, branch string) ([]timeline.BranchIndexEntry, error) {
	files, err := xfer.ListFiles(ctx, layout.ArchivesDir())
	if err != nil {
		return nil, err
	}
	prefix := layout.ArchivesDir() + "/"
	var out []timeline.BranchIndexEntry
	for _, file := range files {
		if !strings.HasPrefix(file, prefix) || !strings.HasSuffix(file, ".block") {
			continue
		}
		data, err := timeline.DownloadRemoteTemp(ctx, xfer, file)
		if err != nil {
			continue
		}
		info, err := timeline.ReadNodeBlock(data)
		if err != nil {
			continue
		}
		if info.Header.ProjectID != branch {
			continue
		}
		out = append(out, entryFromBlock(info, data))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out, nil
}

func entryFromBlock(info timeline.NodeBlockInfo, data []byte) timeline.BranchIndexEntry {
	entry := timeline.BranchIndexEntry{
		NodeID:      info.Header.NodeID,
		ParentID:    info.Header.ParentNodeID,
		Branch:      info.Header.ProjectID,
		Seq:         info.Header.Seq,
		Author:      info.Header.Author,
		TimeMs:      info.Header.TimestampMs,
		BlockSHA256: timeline.HashBytes(data),
		BlockSize:   int64(len(data)),
	}
	if meta, err := timeline.NodeMetaFromOps(info.Ops); err == nil {
		entry.Message = meta.Message
		entry.Kind = meta.Kind
		entry.GitSHA = meta.GitSHA
		entry.GitParentSHA = meta.GitParentSHA
		entry.ManifestOID = meta.ManifestOID
		entry.MergeSources = meta.MergeSources
	}
	return entry
}

// importPullEntries downloads and records every node this machine does not
// know yet. Nodes are inserted, never updated: local metadata stays
// authoritative for nodes both sides already have.
func importPullEntries(
	ctx context.Context,
	store *timeline.Store,
	layout timeline.RemoteLayout,
	entries []timeline.BranchIndexEntry,
	branch string,
) (imported, downloaded int, err error) {
	for _, entry := range entries {
		known, err := store.DB.NodeByID(entry.NodeID)
		if err != nil {
			return imported, downloaded, err
		}
		if known.CommitID != "" {
			continue
		}
		remotePath := layout.NodeBlockPath(entry.NodeID)
		data, err := store.ImportNodeBlock(ctx, entry.NodeID, remotePath, entry.BlockSHA256)
		if err != nil {
			return imported, downloaded, err
		}
		downloaded++
		info, err := timeline.ReadNodeBlock(data)
		if err != nil {
			return imported, downloaded, fmt.Errorf("节点块 %s 无法解析：%w", entry.NodeID, err)
		}
		node := timeline.NodeMeta{
			CommitID:     info.Header.NodeID,
			ParentID:     info.Header.ParentNodeID,
			Branch:       branch,
			Seq:          info.Header.Seq,
			Author:       info.Header.Author,
			TimestampMs:  info.Header.TimestampMs,
			Message:      entry.Message,
			GitSHA:       entry.GitSHA,
			GitParentSHA: entry.GitParentSHA,
			ManifestOID:  entry.ManifestOID,
			Kind:         entry.Kind,
			MergeSources: entry.MergeSources,
		}
		if meta, err := timeline.NodeMetaFromOps(info.Ops); err == nil {
			if meta.Message != "" {
				node.Message = meta.Message
			}
			if meta.Kind != "" {
				node.Kind = meta.Kind
			}
			if len(meta.MergeSources) > 0 {
				node.MergeSources = meta.MergeSources
			}
			if meta.GitSHA != "" {
				node.GitSHA = meta.GitSHA
				node.GitParentSHA = meta.GitParentSHA
				node.ManifestOID = meta.ManifestOID
				node.FormatVersion = meta.FormatVersion
			}
		}
		if node.ParentID == "" && entry.ParentID != "" {
			node.ParentID = entry.ParentID
		}
		if node.Seq == 0 && entry.Seq != 0 {
			node.Seq = entry.Seq
		}
		if err := store.DB.ImportNode(node, "node-"+node.CommitID); err != nil {
			return imported, downloaded, err
		}
		imported++
	}
	return imported, downloaded, nil
}

// remoteChainHas reports whether ancestor is reachable from descendant in the
// remote branch's own parent map.
func remoteChainHas(parents map[string]string, ancestor, descendant string) bool {
	if ancestor == "" || descendant == "" {
		return false
	}
	current := descendant
	for i := 0; i < 100_000 && current != ""; i++ {
		if current == ancestor {
			return true
		}
		current = parents[current]
	}
	return false
}

func uniquePullBranch(store *timeline.Store, ref, tip string) string {
	base := strings.ReplaceAll(timeline.BranchNameOfRef(ref), "/", "-")
	if len(base) > 60 {
		base = base[:60]
	}
	suffix := timeline.HashBytes([]byte(tip))[:8]
	candidate := "pull/" + base + "-" + suffix
	for i := 2; i < 1000; i++ {
		existing, err := store.DB.Ref(candidate)
		if err != nil {
			return candidate
		}
		if existing == "" {
			return candidate
		}
		candidate = fmt.Sprintf("pull/%s-%s-%d", base, suffix, i)
	}
	return candidate
}
