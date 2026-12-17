package main

import (
	"context"
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
)

type netdiskProjectsParams struct {
	Root string `json:"root,omitempty"`
}

type netdiskBindParams struct {
	Root       string `json:"root"`
	ProjectID  string `json:"projectId,omitempty"`
	RemoteRoot string `json:"remoteRoot,omitempty"`
	Name       string `json:"name,omitempty"`
}

type remoteProjectInfo struct {
	RemoteRoot     string                     `json:"remoteRoot"`
	DirName        string                     `json:"dirName"`
	Name           string                     `json:"name"`
	ProjectID      string                     `json:"projectId,omitempty"`
	CreatedAtMs    int64                      `json:"createdAtMs,omitempty"`
	DefaultBranch  string                     `json:"defaultBranch,omitempty"`
	HasProjectFile bool                       `json:"hasProjectFile"`
	Branches       []timeline.BranchListEntry `json:"branches"`
	Bound          bool                       `json:"bound"`
}

type netdiskBindResult struct {
	ProjectID  string                     `json:"projectId"`
	Name       string                     `json:"name"`
	RemoteRoot string                     `json:"remoteRoot"`
	Created    bool                       `json:"created"`
	Adopted    bool                       `json:"adopted"`
	Branches   []timeline.BranchListEntry `json:"branches"`
}

func (r netdiskBindResult) toMap() map[string]interface{} {
	return map[string]interface{}{
		"projectId":  r.ProjectID,
		"name":       r.Name,
		"remoteRoot": r.RemoteRoot,
		"created":    r.Created,
		"adopted":    r.Adopted,
		"branches":   r.Branches,
	}
}

// isRemoteNotFound distinguishes "the directory does not exist yet" from a real
// provider error; only the former may be treated as an empty repository.
func isRemoteNotFound(err error) bool {
	return baidu.IsNotFound(err)
}

func (c *core) remoteTransferForList() (timeline.RemoteTransfer, error) {
	if c.transferFor != nil {
		return c.transferFor(), nil
	}
	client, err := c.panClient()
	if err != nil {
		return nil, err
	}
	n := syncConcurrencyFromEnv()
	return timeline.NewBoundedTransfer(timeline.BaiduTransfer{Client: client}, n, n), nil
}

func readRemoteBranchList(ctx context.Context, xfer timeline.RemoteTransfer, root string) []timeline.BranchListEntry {
	path := timeline.NewRemoteLayout(root).BranchesListPath()
	exists, err := xfer.Exists(ctx, path)
	if err != nil || !exists {
		return []timeline.BranchListEntry{}
	}
	data, err := timeline.DownloadRemoteTemp(ctx, xfer, path)
	if err != nil {
		return []timeline.BranchListEntry{}
	}
	idx, err := timeline.ParseBranchList(data)
	if err != nil {
		return []timeline.BranchListEntry{}
	}
	if idx.Branches == nil {
		return []timeline.BranchListEntry{}
	}
	return idx.Branches
}

// netdiskProjects lists the remote project roots so the settings UI can bind by
// stable identity instead of by directory name.
func (c *core) netdiskProjects(ctx context.Context, p netdiskProjectsParams) (map[string]interface{}, error) {
	xfer, err := c.remoteTransferForList()
	if err != nil {
		return nil, err
	}
	client, err := c.panClient()
	if err != nil {
		return nil, err
	}
	out := map[string]interface{}{
		"appRoot":         timeline.AppRoot,
		"userVisibleRoot": timeline.UserVisibleRoot,
		"repos":           []remoteProjectInfo{},
	}
	localID := ""
	if strings.TrimSpace(p.Root) != "" {
		if r, err := c.ensureRepo(p.Root); err == nil {
			localID = r.Config.ProjectID
		}
	}
	items, err := client.List(ctx, timeline.AppRoot+"/nd/repos")
	if err != nil {
		if isRemoteNotFound(err) {
			return out, nil
		}
		return nil, err
	}
	repos := make([]remoteProjectInfo, 0, len(items))
	for _, item := range items {
		if item.IsDir != 1 {
			continue
		}
		info := remoteProjectInfo{
			RemoteRoot: item.Path,
			DirName:    item.ServerFilename,
			Name:       item.ServerFilename,
			Branches:   readRemoteBranchList(ctx, xfer, item.Path),
		}
		if project, exists, err := bdynd.ReadRemoteProject(ctx, xfer, item.Path); err == nil && exists {
			info.HasProjectFile = true
			info.ProjectID = project.ProjectID
			info.Name = project.Name
			info.CreatedAtMs = project.CreatedAtMs
			info.DefaultBranch = project.DefaultBranch
			info.Bound = localID != "" && localID == project.ProjectID
		}
		repos = append(repos, info)
	}
	sort.Slice(repos, func(i, j int) bool { return repos[i].Name < repos[j].Name })
	out["repos"] = repos
	return out, nil
}

// netdiskBind explicitly aligns a local project with a remote one. The caller
// chose the project; this never guesses.
func (c *core) netdiskBind(ctx context.Context, p netdiskBindParams) (map[string]interface{}, error) {
	if strings.TrimSpace(p.Root) == "" {
		return nil, fmt.Errorf("root is required")
	}
	wantID := strings.TrimSpace(p.ProjectID)
	wantRoot := strings.TrimRight(strings.TrimSpace(p.RemoteRoot), "/")
	if wantID == "" && wantRoot == "" {
		return nil, fmt.Errorf("projectId or remoteRoot is required")
	}
	r, err := c.ensureRepo(p.Root)
	if err != nil {
		return nil, err
	}
	xfer, err := c.remoteTransferForList()
	if err != nil {
		return nil, err
	}

	client, err := c.panClient()
	if err != nil {
		return nil, err
	}
	items, err := client.List(ctx, timeline.AppRoot+"/nd/repos")
	if err != nil && !isRemoteNotFound(err) {
		return nil, err
	}
	var target *remoteProjectInfo
	for _, item := range items {
		if item.IsDir != 1 {
			continue
		}
		if wantRoot != "" && item.Path != wantRoot {
			continue
		}
		project, exists, readErr := bdynd.ReadRemoteProject(ctx, xfer, item.Path)
		if readErr != nil {
			return nil, readErr
		}
		if wantID != "" && (!exists || project.ProjectID != wantID) {
			continue
		}
		info := remoteProjectInfo{
			RemoteRoot:     item.Path,
			DirName:        item.ServerFilename,
			Name:           item.ServerFilename,
			HasProjectFile: exists,
			Branches:       readRemoteBranchList(ctx, xfer, item.Path),
		}
		if exists {
			info.ProjectID = project.ProjectID
			info.Name = project.Name
			info.DefaultBranch = project.DefaultBranch
		}
		target = &info
		break
	}
	if target == nil {
		return nil, fmt.Errorf("远端项目不存在，请刷新列表后重试")
	}

	created, adopted := false, false
	project, exists, err := bdynd.ReadRemoteProject(ctx, xfer, target.RemoteRoot)
	if err != nil {
		return nil, err
	}
	if !exists {
		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = target.DirName
		}
		project, err = bdynd.NewRemoteProject(name, r.Config.DefaultBranch)
		if err != nil {
			return nil, err
		}
		if err := bdynd.WriteRemoteProject(ctx, xfer, target.RemoteRoot, project); err != nil {
			return nil, err
		}
		created = true
		adopted = true
	} else if project.ProjectID == "" {
		project, err = bdynd.NewRemoteProject(target.Name, r.Config.DefaultBranch)
		if err != nil {
			return nil, err
		}
		if err := bdynd.WriteRemoteProject(ctx, xfer, target.RemoteRoot, project); err != nil {
			return nil, err
		}
		created = true
	}
	if err := c.bindLocal(r, target.RemoteRoot, project.ProjectID, project.Name); err != nil {
		return nil, err
	}
	if project.DefaultBranch != "" {
		r.Config.DefaultBranch = project.DefaultBranch
	}
	return netdiskBindResult{
		ProjectID:  project.ProjectID,
		Name:       project.Name,
		RemoteRoot: target.RemoteRoot,
		Created:    created,
		Adopted:    adopted,
		Branches:   readRemoteBranchList(ctx, xfer, target.RemoteRoot),
	}.toMap(), nil
}

const remoteProjectCacheTTL = 10 * time.Minute

func (c *core) invalidateRemoteCaches(remoteRoot string) {
	c.cacheMu.Lock()
	delete(c.verifiedLayouts, remoteRoot)
	delete(c.verifiedProjects, remoteRoot)
	c.cacheMu.Unlock()
}

func (c *core) cachedProject(remoteRoot, localID string, tag uintptr) (bdynd.RemoteProject, bool) {
	if localID == "" {
		return bdynd.RemoteProject{}, false
	}
	c.cacheMu.Lock()
	defer c.cacheMu.Unlock()
	entry, ok := c.verifiedProjects[remoteRoot]
	if !ok {
		return bdynd.RemoteProject{}, false
	}
	if entry.localID != localID || entry.xferTag != tag || time.Now().After(entry.expires) {
		delete(c.verifiedProjects, remoteRoot)
		return bdynd.RemoteProject{}, false
	}
	return entry.project, true
}

func (c *core) rememberProject(remoteRoot string, project bdynd.RemoteProject, tag uintptr) {
	if remoteRoot == "" || project.ProjectID == "" {
		return
	}
	c.cacheMu.Lock()
	c.verifiedProjects[remoteRoot] = cachedRemoteProject{
		project: project,
		localID: project.ProjectID,
		xferTag: tag,
		expires: time.Now().Add(remoteProjectCacheTTL),
	}
	c.cacheMu.Unlock()
}

// bindLocal persists the binding and points any cached store at the new remote
// root, so an in-flight flush keeps working with the same Store instance.
func (c *core) bindLocal(r *bdynd.Repo, remoteRoot, projectID, projectName string) error {
	oldRemote := c.remoteRootOf(*r)
	if err := r.BindRemote(bdynd.DefaultRemote, remoteRoot, projectID, projectName); err != nil {
		return err
	}
	unlockRepos := c.lockRepos()
	c.putRepoLocked(r.Root, cloneRepo(r))
	unlockRepos()

	c.invalidateRemoteCaches(oldRemote)
	c.invalidateRemoteCaches(remoteRoot)
	unlock := c.lockStore()
	defer unlock()
	if store, ok := c.getStoreLocked(r.Root); ok {
		store.Remote = timeline.NewRemoteLayout(remoteRoot)
	}
	return nil
}

// ensureRemoteProject enforces the identity rules before any upload:
//   - same id: fine
//   - remote empty: create identity (or adopt an existing identity file) and bind
//   - remote has data but no matching identity: refuse; the user must bind
func (c *core) ensureRemoteProject(ctx context.Context, xfer timeline.RemoteTransfer, r *bdynd.Repo) (bdynd.RemoteProject, error) {
	remoteRoot := c.remoteRootOf(*r)
	localID := r.Config.ProjectID
	tag := c.xferCacheTag(xfer)
	if cached, ok := c.cachedProject(remoteRoot, localID, tag); ok {
		return cached, nil
	}
	project, exists, err := bdynd.ReadRemoteProject(ctx, xfer, remoteRoot)
	if err != nil {
		return bdynd.RemoteProject{}, fmt.Errorf("读取远端项目身份失败：%w", err)
	}
	if exists && localID != "" && localID == project.ProjectID {
		c.rememberProject(remoteRoot, project, tag)
		return project, nil
	}
	hasData, dataErr := bdynd.RemoteRepoHasData(ctx, xfer, remoteRoot)
	if dataErr != nil {
		return bdynd.RemoteProject{}, dataErr
	}
	conflict := func(id, name string) error {
		label := name
		if label == "" {
			label = remoteRoot
		}
		return fmt.Errorf("远端目录已被项目「%s」（projectId %s）占用，请在 设置 → 百度网盘 → 选择远端项目 里显式绑定", label, id)
	}
	if exists {
		if localID != "" {
			return bdynd.RemoteProject{}, conflict(project.ProjectID, project.Name)
		}
		if hasData {
			return bdynd.RemoteProject{}, conflict(project.ProjectID, project.Name)
		}
		if err := c.bindLocal(r, remoteRoot, project.ProjectID, project.Name); err != nil {
			return bdynd.RemoteProject{}, err
		}
		c.rememberProject(remoteRoot, project, tag)
		return project, nil
	}
	if hasData {
		if localID != "" {
			return bdynd.RemoteProject{}, conflict(localID, r.Config.ProjectName)
		}
		return bdynd.RemoteProject{}, fmt.Errorf("远端已有历史数据但缺少项目身份，请在 设置 → 百度网盘 → 选择远端项目 里显式绑定后再同步")
	}
	name := r.Config.ProjectName
	if name == "" {
		name = filepath.Base(r.Root)
	}
	if localID != "" {
		project = bdynd.RemoteProject{ProjectID: localID, Name: name, DefaultBranch: r.Config.DefaultBranch}
	} else {
		project, err = bdynd.NewRemoteProject(name, r.Config.DefaultBranch)
		if err != nil {
			return bdynd.RemoteProject{}, err
		}
	}
	// A brand-new default root (derived from the local folder name) does not
	// exist yet, and upload precreate does not create parent directories.
	if err := ensureRemoteLayout(ctx, xfer, timeline.NewRemoteLayout(remoteRoot), nil); err != nil {
		return bdynd.RemoteProject{}, fmt.Errorf("创建远端项目目录失败：%w", err)
	}
	if err := bdynd.WriteRemoteProject(ctx, xfer, remoteRoot, project); err != nil {
		return bdynd.RemoteProject{}, fmt.Errorf("写入远端项目身份失败：%w", err)
	}
	if err := c.bindLocal(r, remoteRoot, project.ProjectID, project.Name); err != nil {
		return bdynd.RemoteProject{}, err
	}
	c.markLayoutVerified(remoteRoot, tag)
	c.rememberProject(remoteRoot, project, tag)
	return project, nil
}
