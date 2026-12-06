package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"baiduyunStorage/internal/baidu"
	"baiduyunStorage/internal/bdynd"
	"baiduyunStorage/internal/bdynd/timeline"
	"baiduyunStorage/internal/config"
)

// listingXfer is a memory transfer whose ListFiles actually reports its keys,
// which RemoteRepoHasData needs.
type listingXfer struct {
	memXfer
}

func (m *listingXfer) ListFiles(_ context.Context, _ string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]string, 0, len(m.files))
	for path := range m.files {
		out = append(out, path)
	}
	return out, nil
}

// dirEnforcingXfer mimics Baidu upload precreate: a file can only be written
// into a directory that was created first.
type dirEnforcingXfer struct {
	mu    sync.Mutex
	files map[string][]byte
	dirs  map[string]bool
}

func (m *dirEnforcingXfer) UploadFile(_ context.Context, localPath, remotePath string) error {
	m.mu.Lock()
	ok := m.dirs[path.Dir(remotePath)]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("upload %s: parent directory does not exist", remotePath)
	}
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	m.mu.Lock()
	m.files[remotePath] = data
	m.mu.Unlock()
	return nil
}

func (m *dirEnforcingXfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	m.mu.Lock()
	data, ok := m.files[remotePath]
	m.mu.Unlock()
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}

func (m *dirEnforcingXfer) Exists(_ context.Context, remotePath string) (bool, error) {
	m.mu.Lock()
	_, ok := m.files[remotePath]
	m.mu.Unlock()
	return ok, nil
}

func (m *dirEnforcingXfer) ListFiles(_ context.Context, _ string) ([]string, error) { return nil, nil }

func (m *dirEnforcingXfer) DeleteFiles(_ context.Context, _ []string) error { return nil }

func (m *dirEnforcingXfer) Mkdir(_ context.Context, remotePath string) error {
	m.mu.Lock()
	m.dirs[remotePath] = true
	m.mu.Unlock()
	return nil
}

func remoteProjectJSON(t *testing.T, id, name string) []byte {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"schema": 1, "projectId": id, "name": name,
		"createdAtMs": int64(1700000000000), "defaultBranch": "main", "minReader": 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestEnsureRemoteProjectCreatesIdentityAndBinds(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	ctx := context.Background()

	first, err := c.ensureRemoteProject(ctx, xfer, r)
	if err != nil {
		t.Fatal(err)
	}
	if first.ProjectID == "" || first.Name != filepath.Base(dir) {
		t.Fatalf("project = %+v", first)
	}
	remote := c.remoteRootOf(*r)
	if _, ok := xfer.files[remote+"/project.json"]; !ok {
		t.Fatal("project.json not published")
	}
	if r.Config.ProjectID != first.ProjectID {
		t.Fatalf("in-memory binding = %q, want %q", r.Config.ProjectID, first.ProjectID)
	}
	onDisk, err := bdynd.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if onDisk.Config.ProjectID != first.ProjectID {
		t.Fatalf("saved binding = %q", onDisk.Config.ProjectID)
	}

	second, err := c.ensureRemoteProject(ctx, xfer, r)
	if err != nil {
		t.Fatal(err)
	}
	if second.ProjectID != first.ProjectID {
		t.Fatalf("second call changed identity: %q -> %q", first.ProjectID, second.ProjectID)
	}
}

func TestEnsureRemoteProjectRefusesForeignIdentity(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	r.Config.ProjectID = "local-project"
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	remote := c.remoteRootOf(*r)
	xfer.files[remote+"/project.json"] = remoteProjectJSON(t, "remote-project", "别人的项目")
	_, err = c.ensureRemoteProject(context.Background(), xfer, r)
	if err == nil || !strings.Contains(err.Error(), "占用") {
		t.Fatalf("err = %v, want conflict", err)
	}
}

func TestEnsureRemoteProjectRefusesLegacyData(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	remote := c.remoteRootOf(*r)
	xfer.files[remote+"/archives/node-old.block"] = []byte("block")
	_, err = c.ensureRemoteProject(context.Background(), xfer, r)
	if err == nil || !strings.Contains(err.Error(), "显式绑定") {
		t.Fatalf("err = %v, want explicit-bind error", err)
	}
}

func TestEnsureRemoteProjectAdoptsEmptyRemoteIdentity(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	remote := c.remoteRootOf(*r)
	xfer.files[remote+"/project.json"] = remoteProjectJSON(t, "remote-empty", "空项目")
	project, err := c.ensureRemoteProject(context.Background(), xfer, r)
	if err != nil {
		t.Fatal(err)
	}
	if project.ProjectID != "remote-empty" || r.Config.ProjectID != "remote-empty" {
		t.Fatalf("adopted project = %+v, binding = %q", project, r.Config.ProjectID)
	}
}

func newRepoListingServer(t *testing.T, dirs ...string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("method") != "list" {
			t.Fatalf("unexpected method %s", r.URL.Query().Get("method"))
		}
		if r.URL.Query().Get("dir") != timeline.AppRoot+"/nd/repos" {
			t.Fatalf("dir=%s", r.URL.Query().Get("dir"))
		}
		list := make([]map[string]any, 0, len(dirs))
		for _, name := range dirs {
			list = append(list, map[string]any{
				"path":            timeline.AppRoot + "/nd/repos/" + name,
				"server_filename": name,
				"isdir":           1,
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"errno": 0, "list": list})
	}))
}

func TestNetdiskProjectsAndBind(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	server := newRepoListingServer(t, "demo", "legacy")
	defer server.Close()

	dir := t.TempDir()
	c := newTestCore(t)
	c.panClientFor = func() (baidu.Client, error) {
		return baidu.Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL}, nil
	}
	xfer := &listingXfer{memXfer{files: map[string][]byte{}}}
	remoteDemo := timeline.AppRoot + "/nd/repos/demo"
	xfer.files[remoteDemo+"/project.json"] = remoteProjectJSON(t, "pid-demo", "演示项目")
	// Legacy repo without identity, plus one archive so it counts as non-empty.
	remoteLegacy := timeline.AppRoot + "/nd/repos/legacy"
	xfer.files[remoteLegacy+"/archives/node-old.block"] = []byte("block")
	c.transferFor = func() timeline.RemoteTransfer { return xfer }
	ctx := context.Background()

	listed, err := c.netdiskProjects(ctx, netdiskProjectsParams{Root: dir})
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(listed["repos"])
	if !strings.Contains(string(raw), "pid-demo") || !strings.Contains(string(raw), "\"hasProjectFile\":false") {
		t.Fatalf("repos=%s", raw)
	}

	bound, err := c.netdiskBind(ctx, netdiskBindParams{Root: dir, ProjectID: "pid-demo"})
	if err != nil {
		t.Fatal(err)
	}
	if bound["projectId"] != "pid-demo" || bound["remoteRoot"] != remoteDemo {
		t.Fatalf("bind result = %+v", bound)
	}
	onDisk, err := bdynd.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if onDisk.Config.ProjectID != "pid-demo" || onDisk.Config.Remotes[bdynd.DefaultRemote] != remoteDemo {
		t.Fatalf("saved config = %+v", onDisk.Config)
	}

	// Binding the legacy repository creates its identity.
	adopted, err := c.netdiskBind(ctx, netdiskBindParams{Root: dir, RemoteRoot: remoteLegacy})
	if err != nil {
		t.Fatal(err)
	}
	if adopted["created"] != true || adopted["adopted"] != true {
		t.Fatalf("legacy bind = %+v", adopted)
	}
	if _, ok := xfer.files[remoteLegacy+"/project.json"]; !ok {
		t.Fatal("legacy project.json not created")
	}

	// Status reports the local binding without any network call.
	status, err := c.netdiskStatus(dir)
	if err != nil {
		t.Fatal(err)
	}
	project, ok := status["project"].(map[string]interface{})
	if !ok || project["bound"] != true {
		t.Fatalf("status project = %#v", status["project"])
	}
}

func TestNetdiskProjectsMissingReposDirIsEmpty(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"errno": -9, "errmsg": "file not exist"})
	}))
	defer server.Close()
	c := newTestCore(t)
	c.panClientFor = func() (baidu.Client, error) {
		return baidu.Client{Config: config.Config{AccessToken: "tok"}, HTTP: server.Client(), PanURL: server.URL}, nil
	}
	c.transferFor = func() timeline.RemoteTransfer { return &memXfer{files: map[string][]byte{}} }
	out, err := c.netdiskProjects(context.Background(), netdiskProjectsParams{})
	if err != nil {
		t.Fatal(err)
	}
	if repos, ok := out["repos"].([]remoteProjectInfo); !ok || len(repos) != 0 {
		t.Fatalf("repos = %#v", out["repos"])
	}
}

func TestEnsureRemoteProjectCreatesRemoteLayoutBeforeIdentity(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	t.Setenv("BDY_ACCESS_TOKEN", "")
	dir := t.TempDir()
	c := newTestCore(t)
	r, err := c.ensureRepo(dir)
	if err != nil {
		t.Fatal(err)
	}
	xfer := &dirEnforcingXfer{files: map[string][]byte{}, dirs: map[string]bool{}}

	project, err := c.ensureRemoteProject(context.Background(), xfer, r)
	if err != nil {
		t.Fatal(err)
	}
	remote := c.remoteRootOf(*r)
	if !xfer.dirs[remote] {
		t.Fatalf("remote root %s was not created before the identity upload", remote)
	}
	if _, ok := xfer.files[remote+"/project.json"]; !ok {
		t.Fatal("project.json not published")
	}
	if project.ProjectID == "" || r.Config.ProjectID != project.ProjectID {
		t.Fatalf("project = %+v, binding = %q", project, r.Config.ProjectID)
	}
}

func TestBindRequiresIdentityOrRoot(t *testing.T) {
	t.Setenv("BDY_CONFIG_HOME", t.TempDir())
	dir := t.TempDir()
	c := newTestCore(t)
	_, err := c.netdiskBind(context.Background(), netdiskBindParams{Root: dir})
	if err == nil || !strings.Contains(err.Error(), "projectId or remoteRoot") {
		t.Fatalf("err = %v", err)
	}
}
