package bdynd

import (
	"os"
	"path/filepath"
	"testing"
)

func TestInitCreatesBdyNDLayout(t *testing.T) {
	root := t.TempDir()
	r, err := Init(root, InitOptions{RemoteName: "origin", RemoteRoot: "/apps/baiduyunStorage/nd/repos/demo"})
	if err != nil {
		t.Fatal(err)
	}
	mustExist(t, filepath.Join(root, ".bdynd", "config.json"))
	mustExist(t, filepath.Join(root, ".bdynd", "HEAD"))
	mustExist(t, filepath.Join(root, ".bdynd", "refs", "heads", "main"))
	mustExist(t, filepath.Join(root, ".bdynd", "objects", "blobs"))
	mustExist(t, filepath.Join(root, ".bdynd", "objects", "trees"))
	mustExist(t, filepath.Join(root, ".bdynd", "objects", "commits"))
	mustExist(t, filepath.Join(root, ".bdynd", "lfs", "objects"))
	if r.Config.DefaultBranch != "main" {
		t.Fatalf("default branch=%q", r.Config.DefaultBranch)
	}
	if got := r.Config.Remotes["origin"]; got != "/apps/baiduyunStorage/nd/repos/demo" {
		t.Fatalf("origin=%q", got)
	}
}

func TestInitKeepsExistingIdentity(t *testing.T) {
	root := t.TempDir()
	r, err := Init(root, InitOptions{RemoteName: "origin", RemoteRoot: "/nd/repos/first"})
	if err != nil {
		t.Fatal(err)
	}
	if err := r.BindRemote("origin", "/nd/repos/first", "proj-1", "First"); err != nil {
		t.Fatal(err)
	}
	r.Config.DefaultBranch = "trunk"
	if err := SaveConfig(r, r.Config); err != nil {
		t.Fatal(err)
	}

	// Automatic bootstrap calls Init again on every project open: identity,
	// branch and the already-bound remote must survive it.
	again, err := Init(root, InitOptions{RemoteName: "origin", RemoteRoot: "/nd/repos/other"})
	if err != nil {
		t.Fatal(err)
	}
	if again.Config.ProjectID != "proj-1" || again.Config.ProjectName != "First" {
		t.Fatalf("identity lost: %+v", again.Config)
	}
	if again.Config.DefaultBranch != "trunk" {
		t.Fatalf("default branch reset: %q", again.Config.DefaultBranch)
	}
	if got := again.Config.Remotes["origin"]; got != "/nd/repos/first" {
		t.Fatalf("bound remote was overwritten: %q", got)
	}
	if got := again.Config.Remotes["mirror"]; got != "" {
		t.Fatalf("unexpected remote: %q", got)
	}

	third, err := Init(root, InitOptions{RemoteName: "mirror", RemoteRoot: "/nd/repos/mirror"})
	if err != nil {
		t.Fatal(err)
	}
	if got := third.Config.Remotes["mirror"]; got != "/nd/repos/mirror" {
		t.Fatalf("new remote not recorded: %+v", third.Config)
	}
	if got := third.Config.Remotes["origin"]; got != "/nd/repos/first" {
		t.Fatalf("existing remote dropped: %+v", third.Config)
	}
}

func TestOpenFindsParentRepository(t *testing.T) {
	root := t.TempDir()
	_, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(root, "a", "b")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	r, err := Open(nested)
	if err != nil {
		t.Fatal(err)
	}
	if r.Root != root {
		t.Fatalf("root=%q want %q", r.Root, root)
	}
}

func mustExist(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}
