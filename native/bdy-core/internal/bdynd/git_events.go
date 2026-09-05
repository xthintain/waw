package bdynd

import (
	"bufio"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const gitEventsFileName = "git-events.tsv"

// GitCommitEvent is emitted by the local post-commit hook. Fields are limited
// to Git-safe identifiers so the hook never needs JSON escaping or a running
// bdy-core process.
type GitCommitEvent struct {
	SHA       string
	ParentSHA string
	Branch    string
	TimeMs    int64
}

func (r Repo) GitEventsPath() string {
	return filepath.Join(r.Dir, gitEventsFileName)
}

// InstallGitPostCommitHook installs a small wrapper only for real Git repos.
// Existing user hook code is moved once and executed by the wrapper first.
func InstallGitPostCommitHook(root string, r Repo) error {
	gitDir := filepath.Join(root, ".git")
	info, err := os.Stat(gitDir)
	if err != nil || !info.IsDir() {
		return nil
	}
	if err := excludeBdyndFromGit(root); err != nil {
		return err
	}
	hooksDir := filepath.Join(gitDir, "hooks")
	if err := os.MkdirAll(hooksDir, 0o755); err != nil {
		return err
	}
	hookPath := filepath.Join(hooksDir, "post-commit")
	backupPath := filepath.Join(hooksDir, "post-commit.bdynd-original")
	if data, err := os.ReadFile(hookPath); err == nil {
		if !strings.Contains(string(data), "bdynd git event hook") {
			if _, backupErr := os.Stat(backupPath); os.IsNotExist(backupErr) {
				if err := os.Rename(hookPath, backupPath); err != nil {
					return err
				}
			}
		}
	}
	content := fmt.Sprintf(`#!/bin/sh
# bdynd git event hook: records commit metadata; never blocks a Git commit.
if [ -x %q ]; then %q "$@" || true; fi
meta_dir=%q
mkdir -p "$meta_dir" || exit 0
sha=$(git rev-parse HEAD 2>/dev/null) || exit 0
parent=$(git rev-parse HEAD^ 2>/dev/null || true)
branch=$(git branch --show-current 2>/dev/null || true)
now=$(date +%%s000 2>/dev/null || true)
printf '%%s\t%%s\t%%s\t%%s\n' "$sha" "$parent" "$branch" "$now" >> %q
`, backupPath, backupPath, r.Dir, r.GitEventsPath())
	return os.WriteFile(hookPath, []byte(content), 0o755)
}

// excludeBdyndFromGit keeps bdynd's local index, event queue, and timeline
// state out of the project's Git worktree without modifying user-tracked
// .gitignore. The Git anchor reader can therefore distinguish actual project
// changes from bdynd's own metadata.
func excludeBdyndFromGit(root string) error {
	path := filepath.Join(root, ".git", "info", "exclude")
	data, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(line) == ".bdynd/" {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	if len(data) > 0 && !strings.HasSuffix(string(data), "\n") {
		if _, err := f.WriteString("\n"); err != nil {
			return err
		}
	}
	_, err = f.WriteString(".bdynd/\n")
	return err
}

func ReadGitCommitEvents(r Repo) ([]GitCommitEvent, error) {
	f, err := os.Open(r.GitEventsPath())
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []GitCommitEvent
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		parts := strings.Split(scanner.Text(), "\t")
		if len(parts) != 4 || strings.TrimSpace(parts[0]) == "" {
			continue
		}
		var ms int64
		_, _ = fmt.Sscan(parts[3], &ms)
		out = append(out, GitCommitEvent{SHA: parts[0], ParentSHA: parts[1], Branch: parts[2], TimeMs: ms})
	}
	return out, scanner.Err()
}

func AppendGitCommitEvent(r Repo, event GitCommitEvent) error {
	if event.TimeMs == 0 {
		event.TimeMs = time.Now().UnixMilli()
	}
	line := fmt.Sprintf("%s\t%s\t%s\t%d\n", event.SHA, event.ParentSHA, event.Branch, event.TimeMs)
	f, err := os.OpenFile(r.GitEventsPath(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = f.WriteString(line)
	return err
}
