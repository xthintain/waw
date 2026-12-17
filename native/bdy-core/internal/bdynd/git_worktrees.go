package bdynd

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

func worktreesDir(r Repo) string {
	return filepath.Join(r.Dir, "worktrees")
}

func safeWorktreeName(name string) string {
	var b strings.Builder
	for _, r := range name {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		out = "branch"
	}
	return out
}

type GitWorktree struct {
	Path   string
	SHA    string
	Branch string
}

func listGitWorktrees(root string) ([]GitWorktree, error) {
	out, err := gitOutput(root, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	var list []GitWorktree
	var cur GitWorktree
	flush := func() {
		if cur.Path != "" {
			list = append(list, cur)
		}
		cur = GitWorktree{}
	}
	for _, line := range strings.Split(out, "\n") {
		switch {
		case strings.HasPrefix(line, "worktree "):
			flush()
			cur.Path = strings.TrimPrefix(line, "worktree ")
		case strings.HasPrefix(line, "HEAD "):
			cur.SHA = strings.TrimPrefix(line, "HEAD ")
		case strings.HasPrefix(line, "branch "):
			cur.Branch = strings.TrimPrefix(strings.TrimPrefix(line, "branch "), "refs/heads/")
		}
	}
	flush()
	return list, nil
}

func worktreeCovers(list []GitWorktree, sha, branch string) (GitWorktree, bool) {
	for _, wt := range list {
		if branch != "" && wt.Branch == branch && (sha == "" || wt.SHA == sha) {
			return wt, true
		}
		if sha != "" && wt.SHA == sha {
			return wt, true
		}
	}
	return GitWorktree{}, false
}

// EnsureBranchWorktrees creates an isolated worktree per local branch except
// the branch currently checked out at primaryRoot (Git forbids two worktrees
// on the same branch).
func EnsureBranchWorktrees(r Repo) error {
	if err := os.MkdirAll(worktreesDir(r), 0o755); err != nil {
		return err
	}
	current, _ := gitOutput(r.Root, "branch", "--show-current")
	tips, err := localBranchTips(r.Root)
	if err != nil {
		return err
	}
	existing, err := listGitWorktrees(r.Root)
	if err != nil {
		return err
	}
	for _, tip := range tips {
		if tip.Name == current {
			continue
		}
		if _, ok := worktreeCovers(existing, tip.SHA, tip.Name); ok {
			continue
		}
		path := filepath.Join(worktreesDir(r), safeWorktreeName(tip.Name))
		if strings.HasPrefix(tip.Name, "-") {
			return fmt.Errorf("unsafe git branch name %q", tip.Name)
		}
		if err := gitRun(r.Root, "worktree", "add", path, tip.Name); err != nil {
			return err
		}
		existing = append(existing, GitWorktree{Path: path, SHA: tip.SHA, Branch: tip.Name})
	}
	return nil
}

// ResolveGitWorktree returns the directory that should be used for a git
// pointer node. Branch tips reuse the matching worktree (or primaryRoot for
// the currently checked-out branch). Historical SHAs get a detached worktree.
func ResolveGitWorktree(r Repo, sha, branch string) (string, error) {
	if sha == "" {
		return "", fmt.Errorf("git sha is required")
	}
	if !validGitSHA(sha) {
		return "", fmt.Errorf("invalid git sha %q", sha)
	}
	existing, err := listGitWorktrees(r.Root)
	if err != nil {
		return "", err
	}
	if wt, ok := worktreeCovers(existing, sha, branch); ok {
		return wt.Path, nil
	}
	current, _ := gitOutput(r.Root, "branch", "--show-current")
	head, _ := gitOutput(r.Root, "rev-parse", "HEAD")
	if sha == head || (branch != "" && branch == current) {
		return r.Root, nil
	}
	tips, _ := localBranchTips(r.Root)
	for _, tip := range tips {
		if tip.SHA == sha {
			if tip.Name == current {
				return r.Root, nil
			}
			if err := EnsureBranchWorktrees(r); err != nil {
				return "", err
			}
			existing, err = listGitWorktrees(r.Root)
			if err != nil {
				return "", err
			}
			if wt, ok := worktreeCovers(existing, sha, tip.Name); ok {
				return wt.Path, nil
			}
		}
	}
	path := filepath.Join(worktreesDir(r), "detached-"+shortSHA(sha))
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	if err := os.MkdirAll(worktreesDir(r), 0o755); err != nil {
		return "", err
	}
	if err := gitRun(r.Root, "worktree", "add", "--detach", path, sha); err != nil {
		return "", err
	}
	return path, nil
}

func shortSHA(sha string) string {
	if len(sha) > 12 {
		return sha[:12]
	}
	return sha
}
