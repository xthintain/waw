package bdynd

import (
	"os"
	"path/filepath"
	"testing"
)

func TestProbeOriginFreshInit(t *testing.T) {
	root := t.TempDir()
	got, err := ProbeOrigin(root)
	if err != nil || got != OriginFreshInit {
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestProbeOriginGitImport(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	got, err := ProbeOrigin(root)
	if err != nil || got != OriginGitImport {
		t.Fatalf("got=%q err=%v", got, err)
	}
}

func TestProbeOriginDamagedIndexIsHardError(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	path := filepath.Join(root, DirName, "timeline")
	if err := os.MkdirAll(path, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "index.sqlite"), []byte("not a database"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := ProbeOrigin(root)
	if err == nil {
		t.Fatal("expected damaged index error")
	}
}

func TestEnsureInitialGitCommitRefusesExistingRepo(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if err := EnsureInitialGitCommit(root, r); err == nil {
		t.Fatal("expected refuse")
	}
}
