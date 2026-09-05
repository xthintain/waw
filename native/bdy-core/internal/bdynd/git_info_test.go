package bdynd

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReadGitCommitInfoRequiresCleanCommittedWorktree(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("one"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", "a.txt")
	runGit(t, root, "commit", "-m", "first")

	info, err := ReadGitCommitInfo(root)
	if err != nil {
		status, _ := gitOutput(root, "status", "--porcelain")
		t.Fatalf("git info err=%v status=%q", err, status)
	}
	if len(info.SHA) != 40 || info.Branch != "main" {
		t.Fatalf("unexpected git info: %+v", info)
	}

	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("dirty"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err = ReadGitCommitInfo(root)
	if !errors.Is(err, ErrDirtyGitWorktree) {
		t.Fatalf("err=%v want ErrDirtyGitWorktree", err)
	}
}
