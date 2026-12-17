package bdynd

import (
	"context"
	"errors"
	"fmt"
	"os"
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

// gitSafeConfigArgs neutralizes repo-local configuration that can execute
// commands when bdynd inspects an untrusted workspace. Command-line -c values
// take precedence over .git/config.
var gitSafeConfigArgs = []string{
	"-c", "core.fsmonitor=false",
	"-c", "core.hooksPath=" + os.DevNull,
	"-c", "core.sshCommand=false",
	"-c", "credential.helper=",
	"-c", "diff.external=false",
	"-c", "core.pager=cat",
	"-c", "core.editor=true",
	"-c", "sequence.editor=true",
	"-c", "core.autocrlf=false",
	"-c", "core.quotepath=false",
	"-c", "protocol.ext.allow=never",
}

// sanitizedGitEnv removes every inheritable GIT_* variable (which an attacker
// or caller could use to point git at another config/repo) and pins the
// system/global config and interactive behaviour.
func sanitizedGitEnv() []string {
	env := os.Environ()
	out := make([]string, 0, len(env)+3)
	for _, kv := range env {
		name := kv
		if i := strings.IndexByte(kv, '='); i >= 0 {
			name = kv[:i]
		}
		if strings.HasPrefix(strings.ToUpper(name), "GIT_") {
			continue
		}
		out = append(out, kv)
	}
	out = append(out,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_OPTIONAL_LOCKS=0",
	)
	return out
}

// GitCommandContext builds a hardened git command for root (optional). Every
// bdynd git invocation must go through this helper.
func GitCommandContext(ctx context.Context, root string, args ...string) *exec.Cmd {
	if ctx == nil {
		ctx = context.Background()
	}
	full := make([]string, 0, len(gitSafeConfigArgs)+len(args))
	full = append(full, gitSafeConfigArgs...)
	full = append(full, args...)
	cmd := exec.CommandContext(ctx, "git", full...)
	if root != "" {
		cmd.Dir = root
	}
	cmd.Env = sanitizedGitEnv()
	return cmd
}

// GitCommand is GitCommandContext with a background context.
func GitCommand(root string, args ...string) *exec.Cmd {
	return GitCommandContext(context.Background(), root, args...)
}

// validGitSHA reports whether sha is a full 40- or 64-character hexadecimal
// object name. Rejecting everything else (especially values starting with
// "-") prevents untrusted Git event records from injecting git options.
func validGitSHA(sha string) bool {
	if len(sha) != 40 && len(sha) != 64 {
		return false
	}
	for i := 0; i < len(sha); i++ {
		c := sha[i]
		if (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F') {
			continue
		}
		return false
	}
	return true
}

func gitRun(root string, args ...string) error {
	cmd := GitCommand(root, args...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("git %v: %w: %s", args, err, strings.TrimSpace(string(out)))
	}
	return nil
}

// GitHeadSHA returns the commit real Git HEAD points at, or "" for a non-Git
// project or an unborn branch.
func GitHeadSHA(root string) string {
	sha, err := gitOutput(root, "rev-parse", "HEAD")
	if err != nil || !validGitSHA(sha) {
		return ""
	}
	return sha
}

// GitAncestorSHAs lists head and its ancestors newest-first, capped at limit.
// A broken or missing Git repository yields nil.
func GitAncestorSHAs(root, head string, limit int) []string {
	if !validGitSHA(head) || limit <= 0 {
		return nil
	}
	out, err := gitOutput(root, "rev-list", fmt.Sprintf("--max-count=%d", limit), head, "--")
	if err != nil {
		return nil
	}
	fields := strings.Fields(out)
	shas := fields[:0]
	for _, field := range fields {
		if validGitSHA(field) {
			shas = append(shas, field)
		}
	}
	return shas
}

// GitCurrentBranch returns the branch real Git currently has checked out, or
// "" for a detached HEAD / non-Git project.
func GitCurrentBranch(root string) string {
	out, err := gitOutput(root, "branch", "--show-current")
	if err != nil {
		return ""
	}
	return out
}

func gitOutput(root string, args ...string) (string, error) {
	cmd := GitCommand(root, args...)
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}
