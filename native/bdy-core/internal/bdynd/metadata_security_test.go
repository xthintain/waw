package bdynd

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHeadAndRefsRejectTraversal(t *testing.T) {
	r := newTestRepo(t)
	headPath := filepath.Join(r.Dir, "HEAD")
	for _, raw := range []string{"ref: ../config.json\n", "ref: refs/../../escape\n", "ref: /refs/heads/main\n", "ref: refs/heads/../x\n"} {
		if err := os.WriteFile(headPath, []byte(raw), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := HeadCommit(r); err == nil {
			t.Fatalf("HeadCommit accepted %q", raw)
		}
		if err := UpdateHead(r, "sha256:deadbeef"); err == nil {
			t.Fatalf("UpdateHead accepted %q", raw)
		}
	}
	for _, ref := range []string{"../escape", "refs/../../escape", "refs/heads/../x", "refs/heads/./x", "refs\\heads\\x", "/refs/heads/x", "refs/heads/a\x00b", "refs/heads/"} {
		if err := UpdateRef(r, ref, "sha256:deadbeef"); err == nil {
			t.Fatalf("UpdateRef accepted %q", ref)
		}
	}
	for _, name := range []string{"..", ".", "../x", "a..b", "a\\b"} {
		if err := CreateBranch(r, name, "sha256:deadbeef"); err == nil {
			t.Fatalf("CreateBranch accepted %q", name)
		}
	}
}

func TestRefReadDoesNotFollowTraversal(t *testing.T) {
	r := newTestRepo(t)
	// Plant a valid-looking OID in config.json; a ref traversal must not read it.
	cfg, err := os.ReadFile(filepath.Join(r.Dir, "config.json"))
	if err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveRef(r, "../config.json"); err == nil {
		t.Fatalf("ResolveRef traversal returned %q", got)
	}
	if len(cfg) == 0 {
		t.Fatal("unexpected empty config")
	}
}

func TestMetadataSymlinksAreRejected(t *testing.T) {
	outsideDir := t.TempDir()
	outside := filepath.Join(outsideDir, "target.txt")
	const sentinel = "do-not-overwrite"
	writeOutside := func() {
		if err := os.WriteFile(outside, []byte(sentinel), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	writeOutside()
	assertOutside := func(label string) {
		data, err := os.ReadFile(outside)
		if err != nil {
			t.Fatalf("%s: read target: %v", label, err)
		}
		if string(data) != sentinel {
			t.Fatalf("%s: target modified: %q", label, data)
		}
	}

	r := newTestRepo(t)
	configPath := filepath.Join(r.Dir, "config.json")
	headPath := filepath.Join(r.Dir, "HEAD")
	originPath := filepath.Join(r.Dir, originStateFileName)
	indexPath := filepath.Join(r.Dir, "index.json")
	for _, p := range []string{configPath, headPath, originPath, indexPath} {
		_ = os.Remove(p)
		if err := os.Symlink(outside, p); err != nil {
			t.Skipf("symlink unsupported: %v", err)
		}
	}

	if err := SaveConfig(r, r.Config); err == nil {
		t.Fatal("SaveConfig followed symlink")
	}
	assertOutside("config write")
	if _, err := HeadCommit(r); err == nil {
		t.Fatal("HeadCommit followed symlink")
	}
	if err := UpdateHead(r, "sha256:deadbeef"); err == nil {
		t.Fatal("UpdateHead followed symlink")
	}
	assertOutside("head write")
	if err := WriteOriginState(r, OriginState{Origin: "x"}); err == nil {
		t.Fatal("WriteOriginState followed symlink")
	}
	assertOutside("origin write")
	if _, err := LoadIndex(r); err == nil {
		t.Fatal("LoadIndex followed symlink")
	}
	if err := SaveIndex(r, Index{Entries: map[string]IndexEntry{}}); err == nil {
		t.Fatal("SaveIndex followed symlink")
	}
	assertOutside("index write")
}

func TestGitHooksRejectSymlinkedDestinations(t *testing.T) {
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "victim.txt")
	const sentinel = "original-hook"
	if err := os.WriteFile(outsideFile, []byte(sentinel), 0o644); err != nil {
		t.Fatal(err)
	}
	assertOutside := func(label string) {
		data, err := os.ReadFile(outsideFile)
		if err != nil {
			t.Fatalf("%s: %v", label, err)
		}
		if string(data) != sentinel {
			t.Fatalf("%s: outside file changed: %q", label, data)
		}
	}

	t.Run("hook file symlink", func(t *testing.T) {
		root := t.TempDir()
		hooksDir := filepath.Join(root, ".git", "hooks")
		if err := os.MkdirAll(hooksDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideFile, filepath.Join(hooksDir, "post-commit")); err != nil {
			t.Skipf("symlink unsupported: %v", err)
		}
		r := Repo{Root: root, Dir: filepath.Join(root, DirName)}
		if err := InstallGitHooks(root, r); err == nil {
			t.Fatal("InstallGitHooks wrote through symlinked hook")
		}
		assertOutside("hook file")
	})

	t.Run("hooks dir symlink", func(t *testing.T) {
		root := t.TempDir()
		if err := os.MkdirAll(filepath.Join(root, ".git"), 0o755); err != nil {
			t.Fatal(err)
		}
		targetDir := t.TempDir()
		if err := os.Symlink(targetDir, filepath.Join(root, ".git", "hooks")); err != nil {
			t.Skipf("symlink unsupported: %v", err)
		}
		r := Repo{Root: root, Dir: filepath.Join(root, DirName)}
		if err := InstallGitHooks(root, r); err == nil {
			t.Fatal("InstallGitHooks followed symlinked hooks dir")
		}
		if entries, _ := os.ReadDir(targetDir); len(entries) != 0 {
			t.Fatalf("outside hooks dir received files: %v", entries)
		}
	})

	t.Run("exclude file symlink", func(t *testing.T) {
		root := t.TempDir()
		infoDir := filepath.Join(root, ".git", "info")
		if err := os.MkdirAll(infoDir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(outsideFile, filepath.Join(infoDir, "exclude")); err != nil {
			t.Skipf("symlink unsupported: %v", err)
		}
		r := Repo{Root: root, Dir: filepath.Join(root, DirName)}
		if err := InstallGitHooks(root, r); err == nil {
			t.Fatal("InstallGitHooks wrote through symlinked exclude")
		}
		assertOutside("exclude")
	})
}

func TestAddRejectsTraversalAndSkipsSymlinks(t *testing.T) {
	root := t.TempDir()
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	outsideDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(outsideDir, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "real.txt"), []byte("real"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{
		"../" + filepath.Base(outsideDir) + "/secret.txt",
		filepath.Join(outsideDir, "secret.txt"),
		"sub/../../" + filepath.Base(outsideDir) + "/secret.txt",
	} {
		if err := Add(r, []string{p}); err == nil {
			t.Fatalf("Add accepted traversal path %q", p)
		}
	}

	if err := os.Symlink(filepath.Join(outsideDir, "secret.txt"), filepath.Join(root, "link.txt")); err != nil {
		t.Logf("skipping symlink assertions: %v", err)
		return
	}
	if err := os.Symlink(filepath.Join(outsideDir, "missing.txt"), filepath.Join(root, "dangling.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, filepath.Join(root, "linkdir")); err != nil {
		t.Fatal(err)
	}
	if err := Add(r, []string{"."}); err != nil {
		t.Fatal(err)
	}
	idx, err := LoadIndex(r)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := idx.Entries["real.txt"]; !ok {
		t.Fatalf("real file missing from index: %+v", idx.Entries)
	}
	for path := range idx.Entries {
		if strings.Contains(path, "link") || strings.Contains(path, "dangling") || strings.Contains(path, "secret") {
			t.Fatalf("symlink target indexed: %q", path)
		}
	}
	if err := Add(r, []string{"link.txt", "dangling.txt"}); err != nil {
		t.Fatalf("adding symlink should be skipped without error: %v", err)
	}
	idx, err = LoadIndex(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(idx.Entries) != 1 {
		t.Fatalf("unexpected index entries after symlink add: %+v", idx.Entries)
	}
}
