package bdynd

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	gitEventsFileName       = "git-events.tsv"
	gitEventsOffsetFileName = "git-events.offset"
)

// GitCommitEvent is emitted by the local post-commit hook. Fields are limited
// to Git-safe identifiers so the hook never needs JSON escaping or a running
// bdy-core process.
type GitCommitEvent struct {
	SHA string
	// ParentSHA holds every parent SHA separated by spaces (a merge commit has
	// more than one). Older hooks wrote a single SHA here.
	ParentSHA string
	Branch    string
	TimeMs    int64
}

// ParentSHAs returns the recorded parents in order. An empty root commit has
// none.
func (e GitCommitEvent) ParentSHAs() []string {
	return strings.Fields(e.ParentSHA)
}

func (r Repo) GitEventsPath() string {
	return filepath.Join(r.Dir, gitEventsFileName)
}

// GitEventsOffsetPath is the byte offset of the first unconsumed event line.
// The hook only appends, so the queue is never rewritten and the offset is
// enough to make every consume O(new events) instead of O(history).
func (r Repo) GitEventsOffsetPath() string {
	return filepath.Join(r.Dir, gitEventsOffsetFileName)
}

// InstallGitHooks installs bdynd's own Git hooks for real repositories:
//
//   - post-commit      → commit events (git-events.tsv)
//   - reference-transaction → branch creation events (git-branches.tsv)
//
// User hooks are moved once and their code runs first; every bdynd path ends
// with `|| true`, so a broken hook can never block a Git command.
func InstallGitHooks(root string, r Repo) error {
	gitDir := filepath.Join(root, ".git")
	info, err := os.Lstat(gitDir)
	if err != nil {
		return nil
	}
	if info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("refusing to install hooks through symlinked .git")
	}
	if !info.IsDir() {
		return nil
	}
	if err := excludeBdyndFromGit(root); err != nil {
		return err
	}
	hooksRel := ".git/hooks"
	if err := EnsureNoSymlinkComponents(root, hooksRel); err != nil {
		return err
	}
	hooksDir := filepath.Join(gitDir, "hooks")
	if err := os.MkdirAll(hooksDir, 0o755); err != nil {
		return err
	}
	if err := EnsureNoSymlinkComponents(root, hooksRel); err != nil {
		return err
	}
	if err := installHook(root, hooksRel, "post-commit", "bdynd git event hook", postCommitHook(r)); err != nil {
		return err
	}
	return installHook(root, hooksRel, "reference-transaction", "bdynd git branch hook", branchHook(r))
}

// installHook writes one hook script, preserving every user hook it replaces
// as a .bdynd-original sibling; the wrapper runs those siblings first.
//
// The backup is versioned rather than single-slot: users (and their tooling)
// reinstall the same hook path later — the auto-push hook in this repository
// is one — and overwriting the one backup would silently drop whichever hook
// came before it. Identical content is not copied twice.
func installHook(root, hooksRel, name, marker, content string) error {
	hookRel := hooksRel + "/" + name
	data, err := ReadFileNoFollow(root, hookRel)
	if err == nil && !strings.Contains(string(data), marker) {
		if err := preserveHook(root, hookRel, data); err != nil {
			return err
		}
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	if data, err := ReadFileNoFollow(root, hookRel); err == nil && string(data) == content {
		return nil
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	return WriteFileNoFollow(root, hookRel, []byte(content), 0o755)
}

// preserveHook keeps one foreign hook as <hook>.bdynd-original[-N]. Reusing an
// existing identical copy makes reinstalling ours idempotent.
func preserveHook(root, hookRel string, data []byte) error {
	base := hookRel + ".bdynd-original"
	candidate := base
	for index := 2; ; index++ {
		existing, err := ReadFileNoFollow(root, candidate)
		if os.IsNotExist(err) {
			return WriteFileNoFollow(root, candidate, data, 0o755)
		}
		if err == nil {
			if string(existing) == string(data) {
				return nil
			}
			candidate = fmt.Sprintf("%s-%d", base, index)
			continue
		}
		return err
	}
}

// shellSingleQuote renders s as a POSIX shell single-quoted literal. Every
// embedded single quote is closed, escaped with a backslash and re-opened so
// no character in s (including $(), backticks, spaces and newlines) is
// interpreted by the shell. NUL cannot appear in an operating-system path and
// is stripped defensively.
func shellSingleQuote(s string) string {
	s = strings.ReplaceAll(s, "\x00", "")
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func postCommitHook(r Repo) string {
	// Git for Windows runs hooks under Git Bash. Slash paths (C:/…) are
	// understood by Git Bash and by POSIX hosts alike. Paths are single-quoted
	// literals: Go %q double quotes would still expand $() and backticks.
	hookPath := filepath.ToSlash(filepath.Join(r.Root, ".git", "hooks", "post-commit"))
	return fmt.Sprintf(`#!/bin/sh
# bdynd git event hook: runs the user's own hooks first, then records this
# commit; never blocks a Git commit.
hook=%s
for f in "$hook".bdynd-original*; do
  if [ -x "$f" ]; then "$f" "$@" || true; fi
done
meta_dir=%s
mkdir -p "$meta_dir" || exit 0
sha=$(git rev-parse HEAD 2>/dev/null) || exit 0
parent=$(git rev-list --parents -n 1 HEAD 2>/dev/null | cut -d' ' -f2-)
branch=$(git branch --show-current 2>/dev/null || true)
now=$(date +%%s000 2>/dev/null || true)
printf '%%s\t%%s\t%%s\t%%s\n' "$sha" "$parent" "$branch" "$now" >> %s
`, shellSingleQuote(hookPath), shellSingleQuote(filepath.ToSlash(r.Dir)), shellSingleQuote(filepath.ToSlash(r.GitEventsPath())))
}

func branchHook(r Repo) string {
	hookPath := filepath.ToSlash(filepath.Join(r.Root, ".git", "hooks", "reference-transaction"))
	return fmt.Sprintf(`#!/bin/sh
# bdynd git branch hook: runs the user's own hooks first, then records newly
# created local branches; never blocks Git.
hook=%s
tmp=$(mktemp 2>/dev/null) || tmp=
if [ -n "$tmp" ]; then cat > "$tmp"; fi
for f in "$hook".bdynd-original*; do
  if [ -x "$f" ]; then "$f" "$@" < "${tmp:-/dev/null}" || true; fi
done
[ "$1" = "committed" ] || { [ -n "$tmp" ] && rm -f "$tmp"; exit 0; }
meta_dir=%s
mkdir -p "$meta_dir" || { [ -n "$tmp" ] && rm -f "$tmp"; exit 0; }
now=$(date +%%s000 2>/dev/null || true)
while IFS=' ' read -r old new ref; do
  case "$ref" in refs/heads/*) ;; *) continue ;; esac
  case "$old" in *[!0]*) continue ;; esac
  [ -n "$new" ] || continue
  case "$new" in *[!0]*) ;; *) continue ;; esac
  branch=${ref#refs/heads/}
  [ -n "$branch" ] || continue
  printf '%%s\t%%s\t%%s\n' "$branch" "$new" "$now" >> %s
done < "${tmp:-/dev/null}"
[ -n "$tmp" ] && rm -f "$tmp"
exit 0
`, shellSingleQuote(hookPath), shellSingleQuote(filepath.ToSlash(r.Dir)), shellSingleQuote(filepath.ToSlash(r.GitBranchesPath())))
}

// excludeBdyndFromGit keeps bdynd's local index, event queue, and timeline
// state out of the project's Git worktree without modifying user-tracked
// .gitignore. The Git anchor reader can therefore distinguish actual project
// changes from bdynd's own metadata.
func excludeBdyndFromGit(root string) error {
	rel := ".git/info/exclude"
	data, err := ReadFileNoFollow(root, rel)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.TrimSpace(line) == ".bdynd/" {
			return nil
		}
	}
	infoRel := ".git/info"
	if err := EnsureNoSymlinkComponents(root, infoRel); err != nil {
		return err
	}
	infoDir := filepath.Join(root, ".git", "info")
	if err := os.MkdirAll(infoDir, 0o755); err != nil {
		return err
	}
	if err := EnsureNoSymlinkComponents(root, infoRel); err != nil {
		return err
	}
	next := append([]byte(nil), data...)
	if len(next) > 0 && !strings.HasSuffix(string(next), "\n") {
		next = append(next, '\n')
	}
	next = append(next, []byte(".bdynd/\n")...)
	return WriteFileNoFollow(root, rel, next, 0o644)
}

// ReadGitCommitEvents reads the whole queue from the start. Consumers that
// track progress use readGitCommitEventLinesFrom instead.
func ReadGitCommitEvents(r Repo) ([]GitCommitEvent, error) {
	lines, _, err := readGitCommitEventLinesFrom(r, 0)
	if err != nil {
		return nil, err
	}
	out := make([]GitCommitEvent, 0, len(lines))
	for _, line := range lines {
		if line.event.SHA == "" {
			continue
		}
		out = append(out, line.event)
	}
	return out, nil
}

// gitCommitEventLine couples a parsed event with the offset just past its
// newline, so the consumer can advance only after the event was handled.
type gitCommitEventLine struct {
	event GitCommitEvent
	end   int64
}

// readGitCommitEventLinesFrom parses complete lines at or after offset. A line
// still being appended by the hook is not returned (no trailing newline yet),
// and an offset past the end of the file replays from the start — consumption
// is idempotent, so a truncated or replaced queue is safe.
func readGitCommitEventLinesFrom(r Repo, offset int64) ([]gitCommitEventLine, int64, error) {
	data, err := readRepoMetadata(r, gitEventsFileName)
	if os.IsNotExist(err) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, offset, err
	}
	if offset < 0 || offset > int64(len(data)) {
		offset = 0
	}
	data = data[offset:]
	var out []gitCommitEventLine
	cursor := 0
	for {
		nl := bytes.IndexByte(data[cursor:], '\n')
		if nl < 0 {
			break
		}
		raw := string(data[cursor : cursor+nl])
		cursor += nl + 1
		// Malformed lines stay in the stream with an empty SHA so the consumer
		// can move past them instead of retrying them forever.
		event, _ := parseGitCommitEventLine(raw)
		out = append(out, gitCommitEventLine{event: event, end: offset + int64(cursor)})
	}
	return out, offset, nil
}

func parseGitCommitEventLine(line string) (GitCommitEvent, bool) {
	parts := strings.Split(line, "\t")
	if len(parts) != 4 {
		return GitCommitEvent{}, false
	}
	sha := strings.TrimSpace(parts[0])
	if !validGitSHA(sha) {
		return GitCommitEvent{}, false
	}
	if parts[0] != sha {
		parts[0] = sha
	}
	for _, parent := range strings.Fields(parts[1]) {
		if !validGitSHA(parent) {
			return GitCommitEvent{}, false
		}
	}
	var ms int64
	_, _ = fmt.Sscan(parts[3], &ms)
	return GitCommitEvent{SHA: sha, ParentSHA: parts[1], Branch: parts[2], TimeMs: ms}, true
}

// readGitEventsOffset returns the stored offset; a missing or corrupt file
// means "consume from the start", which is safe because node creation is
// idempotent.
func readGitEventsOffset(r Repo) int64 {
	data, err := readRepoMetadata(r, gitEventsOffsetFileName)
	if err != nil {
		return 0
	}
	offset, err := strconv.ParseInt(strings.TrimSpace(string(data)), 10, 64)
	if err != nil || offset < 0 {
		return 0
	}
	return offset
}

func writeGitEventsOffset(r Repo, offset int64) error {
	return writeRepoMetadata(r, gitEventsOffsetFileName, []byte(strconv.FormatInt(offset, 10)), 0o644)
}

func AppendGitCommitEvent(r Repo, event GitCommitEvent) error {
	if event.TimeMs == 0 {
		event.TimeMs = time.Now().UnixMilli()
	}
	line := fmt.Sprintf("%s\t%s\t%s\t%d\n", event.SHA, event.ParentSHA, event.Branch, event.TimeMs)
	existing, err := readRepoMetadataOptional(r, gitEventsFileName)
	if err != nil {
		return err
	}
	return writeRepoMetadata(r, gitEventsFileName, append(existing, []byte(line)...), 0o644)
}
