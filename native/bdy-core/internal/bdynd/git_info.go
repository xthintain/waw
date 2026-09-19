package bdynd

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

var ErrDirtyGitWorktree = errors.New("git worktree has uncommitted changes")

// GitCommitInfo is the immutable Git anchor stored on an engineering-tree node.
type GitCommitInfo struct {
	SHA       string
	ParentSHA string
	Branch    string
}

// ReadGitCommitInfo requires an existing clean Git commit. Engineering-tree
// nodes must not pretend a dirty worktree is a commit-backed version.
func ReadGitCommitInfo(root string) (GitCommitInfo, error) {
	status, err := gitOutput(root, "status", "--porcelain")
	if err != nil {
		return GitCommitInfo{}, err
	}
	if status != "" {
		return GitCommitInfo{}, ErrDirtyGitWorktree
	}
	sha, err := gitOutput(root, "rev-parse", "HEAD")
	if err != nil {
		return GitCommitInfo{}, err
	}
	parent, _ := gitOutput(root, "rev-parse", "HEAD^")
	branch, _ := gitOutput(root, "branch", "--show-current")
	return GitCommitInfo{SHA: sha, ParentSHA: parent, Branch: branch}, nil
}

func gitRun(root string, args ...string) error {
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("git %v: %w: %s", args, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func gitOutput(root string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}
