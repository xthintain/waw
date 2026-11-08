package main

import (
	"context"
	"path"
	"strings"

	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type netdiskVerifyParams struct {
	Root string `json:"root"`
}

type verifyBranch struct {
	Ref       string `json:"ref"`
	LocalTip  string `json:"localTip,omitempty"`
	RemoteTip string `json:"remoteTip,omitempty"`
	State     string `json:"state"`
	NodeCount int    `json:"nodeCount,omitempty"`
}

type verifyReport struct {
	ProjectID   string         `json:"projectId,omitempty"`
	ProjectName string         `json:"projectName,omitempty"`
	Bound       bool           `json:"bound"`
	RemoteRoot  string         `json:"remoteRoot"`
	Branches    []verifyBranch `json:"branches"`
	Synced      int            `json:"synced"`
	Ahead       int            `json:"ahead"`
	Behind      int            `json:"behind"`
	Diverged    int            `json:"diverged"`
	LocalOnly   int            `json:"localOnly"`
	RemoteOnly  int            `json:"remoteOnly"`
	Pending     int            `json:"pending"`
}

// netdiskVerify compares local refs with the remote branch list without
// changing anything on either side. It is the "is the netdisk really holding
// everything?" answer the settings panel shows.
func (c *core) netdiskVerify(ctx context.Context, p netdiskVerifyParams) (verifyReport, error) {
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return verifyReport{}, err
	}
	store, err := c.localStore(*r)
	if err != nil {
		return verifyReport{}, err
	}
	xfer := c.liveTransfer()
	if xfer == nil {
		return verifyReport{}, errNetdisk("waiting for netdisk credentials")
	}
	remoteRoot := c.remoteRootOf(*r)
	report := verifyReport{
		ProjectID:   r.Config.ProjectID,
		ProjectName: r.Config.ProjectName,
		Bound:       r.Config.ProjectID != "",
		RemoteRoot:  remoteRoot,
		Branches:    []verifyBranch{},
	}
	if project, exists, err := bdynd.ReadRemoteProject(ctx, xfer, remoteRoot); err == nil && exists {
		report.ProjectID = project.ProjectID
		report.ProjectName = project.Name
		report.Bound = r.Config.ProjectID == project.ProjectID
	}
	if wait, err := store.LoadSyncWait(); err == nil {
		report.Pending = len(wait.Pending)
	}

	remote := readRemoteRefTips(ctx, xfer, remoteRoot)
	refs, err := store.DB.RefsAll()
	if err != nil {
		return verifyReport{}, err
	}
	localTips := map[string]string{}
	seen := map[string]bool{}
	for _, ref := range refs {
		if ref.Name == "" || ref.Name == "HEAD" || ref.NodeID == "" {
			continue
		}
		localTips[ref.Name] = ref.NodeID
	}
	for ref, remoteTip := range remote {
		localTip := localTips[ref]
		entry := verifyBranch{Ref: ref, LocalTip: localTip, RemoteTip: remoteTip}
		switch {
		case localTip == "":
			entry.State = "remote_only"
			report.RemoteOnly++
		case localTip == remoteTip:
			entry.State = "synced"
			report.Synced++
		case localAncestor(store, localTip, remoteTip):
			// Remote advanced on top of what we have.
			entry.State = "behind"
			report.Behind++
		case localAncestor(store, remoteTip, localTip):
			entry.State = "ahead"
			report.Ahead++
		case !localKnows(store, remoteTip):
			// The remote tip is not here; most likely the other side is ahead.
			entry.State = "behind"
			report.Behind++
		default:
			entry.State = "diverged"
			report.Diverged++
		}
		seen[ref] = true
		report.Branches = append(report.Branches, entry)
	}
	for ref, localTip := range localTips {
		if seen[ref] {
			continue
		}
		report.Branches = append(report.Branches, verifyBranch{Ref: ref, LocalTip: localTip, State: "local_only"})
		report.LocalOnly++
	}
	return report, nil
}

func localKnows(store *timeline.Store, nodeID string) bool {
	if nodeID == "" {
		return false
	}
	node, err := store.DB.NodeByID(nodeID)
	return err == nil && node.CommitID != ""
}

// localAncestor reports whether ancestor is reachable from descendant through
// the local parent chain. Unknown nodes end the walk with false.
func localAncestor(store *timeline.Store, ancestor, descendant string) bool {
	if ancestor == "" || descendant == "" {
		return false
	}
	current := descendant
	for i := 0; i < 100_000 && current != ""; i++ {
		if current == ancestor {
			return true
		}
		node, err := store.DB.NodeByID(current)
		if err != nil || node.CommitID == "" {
			return false
		}
		current = node.ParentID
	}
	return false
}

// readRemoteRefTips prefers the published branch list and falls back to the
// refs directory (legacy repositories without indexes).
func readRemoteRefTips(ctx context.Context, xfer timeline.RemoteTransfer, remoteRoot string) map[string]string {
	out := map[string]string{}
	layout := timeline.NewRemoteLayout(remoteRoot)
	if exists, err := xfer.Exists(ctx, layout.BranchesListPath()); err == nil && exists {
		if data, err := timeline.DownloadRemoteTemp(ctx, xfer, layout.BranchesListPath()); err == nil {
			if list, err := timeline.ParseBranchList(data); err == nil {
				for _, branch := range list.Branches {
					if branch.Ref != "" && branch.Tip != "" {
						out[branch.Ref] = branch.Tip
					}
				}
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
		if !strings.HasPrefix(file, prefix) {
			continue
		}
		name := path.Base(file)
		if !strings.HasSuffix(name, ".json") {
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
		name = strings.TrimSuffix(name, ".json")
		if ref.Ref != "" {
			name = ref.Ref
		} else {
			name = timeline.DecodeBranchFileName(name)
		}
		out[name] = ref.NodeID
	}
	return out
}
