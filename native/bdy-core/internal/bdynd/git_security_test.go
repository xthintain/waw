package bdynd

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestShellSingleQuoteEscapesEveryMetacharacter(t *testing.T) {
	in := "/tmp/a $(touch pwned) `id`/it's here\nsecond"
	want := "'/tmp/a $(touch pwned) `id`/it'\\''s here\nsecond'"
	if got := shellSingleQuote(in); got != want {
		t.Fatalf("shellSingleQuote(%q) = %q, want %q", in, got, want)
	}
	if sh, err := exec.LookPath("sh"); err == nil {
		out, err := exec.Command(sh, "-c", "printf %s "+shellSingleQuote(in)).Output()
		if err != nil {
			t.Fatalf("sh eval: %v", err)
		}
		if string(out) != in {
			t.Fatalf("shell expanded quoted value: got %q, want %q", out, in)
		}
	}
}

func TestGitHooksUseSingleQuotedMaliciousPaths(t *testing.T) {
	root := filepath.Join(t.TempDir(), "proj $(touch pwned) `id` it's here")
	r := Repo{Root: root, Dir: filepath.Join(root, ".bdynd")}
	hookPath := filepath.ToSlash(filepath.Join(root, ".git", "hooks", "post-commit"))
	content := postCommitHook(r)
	if !strings.Contains(content, "hook="+shellSingleQuote(hookPath)) {
		t.Fatalf("post-commit hook does not single-quote hook path:\n%s", content)
	}
	if !strings.Contains(content, "meta_dir="+shellSingleQuote(filepath.ToSlash(r.Dir))) {
		t.Fatalf("post-commit hook does not single-quote metadata dir:\n%s", content)
	}
	branch := branchHook(r)
	if !strings.Contains(branch, "hook="+shellSingleQuote(filepath.ToSlash(filepath.Join(root, ".git", "hooks", "reference-transaction")))) {
		t.Fatalf("branch hook does not single-quote hook path:\n%s", branch)
	}
	if strings.Contains(content, "hook=\"") || strings.Contains(branch, "hook=\"") {
		t.Fatal("hook still uses double-quoted Go interpolation")
	}
}

func TestParseGitCommitEventLineValidatesSHAs(t *testing.T) {
	valid40 := strings.Repeat("a", 40)
	valid64 := strings.Repeat("A", 64)
	if event, ok := parseGitCommitEventLine(valid40 + "\t\tmain\t1"); !ok || event.SHA != valid40 {
		t.Fatalf("valid SHA rejected: %+v ok=%v", event, ok)
	}
	if event, ok := parseGitCommitEventLine(valid64 + "\t" + valid40 + "\tmain\t1"); !ok || event.SHA != valid64 {
		t.Fatalf("valid 64-char SHA rejected: %+v ok=%v", event, ok)
	}
	bad := []string{
		"--output=evil.txt\t\tmain\t1",
		"-c" + strings.Repeat("a", 38) + "\t\tmain\t1",
		strings.Repeat("a", 39) + "\t\tmain\t1",
		strings.Repeat("g", 40) + "\t\tmain\t1",
		valid40 + "\t--output=evil.txt\tmain\t1",
		valid40 + "\t" + strings.Repeat("z", 40) + "\tmain\t1",
	}
	for _, line := range bad {
		if event, ok := parseGitCommitEventLine(line); ok {
			t.Fatalf("malicious line %q parsed as %+v", line, event)
		}
	}
}

func TestReadGitCommitEventsSkipsMaliciousSHA(t *testing.T) {
	r := newTestRepo(t)
	valid := strings.Repeat("d", 40)
	lines := "--output=evil.txt\t\tmain\t1\n" +
		valid + "\t--output=evil2.txt\tmain\t2\n" +
		valid + "\t\tmain\t3\n"
	if err := os.WriteFile(r.GitEventsPath(), []byte(lines), 0o644); err != nil {
		t.Fatal(err)
	}
	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].SHA != valid {
		t.Fatalf("events = %+v, want only the valid event", events)
	}
	for _, name := range []string{"evil.txt", "evil2.txt"} {
		if _, err := os.Stat(filepath.Join(r.Root, name)); !os.IsNotExist(err) {
			t.Fatalf("malicious SHA created %s: %v", name, err)
		}
	}
}

func TestConsumeGitCommitEventsSkipsMaliciousSHAWithoutRunningGit(t *testing.T) {
	root := t.TempDir()
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	store := newGitTimelineStore(t, r)
	if err := os.WriteFile(r.GitEventsPath(), []byte("--output=pwned.txt\t\tmain\t1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	nodes, err := ConsumeGitCommitEvents(context.Background(), r, store)
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 0 {
		t.Fatalf("malicious event produced nodes: %+v", nodes)
	}
	if _, err := os.Stat(filepath.Join(r.Root, "pwned.txt")); !os.IsNotExist(err) {
		t.Fatalf("malicious event created pwned.txt: %v", err)
	}
	if offset := readGitEventsOffset(r); offset == 0 {
		t.Fatal("malformed event offset was not advanced")
	}
}

func TestGitCommitLookupsRejectInvalidSHA(t *testing.T) {
	root := t.TempDir()
	bad := "--output=" + filepath.Join(root, "pwned.txt")
	if _, _, err := gitCommitAuthorAndSubject(root, bad); err == nil {
		t.Fatal("gitCommitAuthorAndSubject accepted option injection")
	}
	if _, _, _, err := gitCommitMeta(root, bad); err == nil {
		t.Fatal("gitCommitMeta accepted option injection")
	}
	if parent := gitParentSHA(root, bad); parent != "" {
		t.Fatalf("gitParentSHA accepted option injection: %q", parent)
	}
	if _, err := os.Stat(filepath.Join(root, "pwned.txt")); !os.IsNotExist(err) {
		t.Fatalf("option injection created file: %v", err)
	}
}

func TestReadGitBranchEventsSkipsMaliciousSHA(t *testing.T) {
	r := newTestRepo(t)
	lines := "feature\t--output=pwned.txt\t1\n" +
		"feature\t" + strings.Repeat("g", 40) + "\t2\n" +
		"feature\t" + strings.Repeat("e", 40) + "\t3\n"
	if err := os.WriteFile(r.GitBranchesPath(), []byte(lines), 0o644); err != nil {
		t.Fatal(err)
	}
	events, err := ReadGitBranchEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || events[0].SHA != strings.Repeat("e", 40) {
		t.Fatalf("events = %+v, want only the valid one", events)
	}
}

func TestGitCommandNeutralizesRepoConfigAndEnvironment(t *testing.T) {
	t.Setenv("GIT_DIR", "/tmp/attacker-git-dir")
	t.Setenv("GIT_EXTERNAL_DIFF", "/tmp/evil-diff")
	cmd := GitCommand(t.TempDir(), "status", "--porcelain")
	joined := strings.Join(cmd.Args, " ")
	for _, want := range []string{
		"core.fsmonitor=false",
		"core.hooksPath=",
		"credential.helper=",
		"diff.external=false",
	} {
		if !strings.Contains(joined, want) {
			t.Fatalf("GitCommand args %q missing %q", joined, want)
		}
	}
	foundNoSystem := false
	for _, kv := range cmd.Env {
		upper := strings.ToUpper(kv)
		if strings.HasPrefix(upper, "GIT_DIR=") {
			t.Fatalf("inherited GIT_DIR leaked into git environment: %s", kv)
		}
		if upper == "GIT_CONFIG_NOSYSTEM=1" {
			foundNoSystem = true
		}
	}
	if !foundNoSystem {
		t.Fatal("GIT_CONFIG_NOSYSTEM=1 missing from git environment")
	}
}

func TestGitOperationsDoNotExecuteRepoLocalHooks(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")
	runGit(t, root, "branch", "feature")
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	maliciousHooks := t.TempDir()
	marker := filepath.Join(t.TempDir(), "hook-ran.txt")
	script := "#!/bin/sh\nprintf pwned > " + shellSingleQuote(filepath.ToSlash(marker)) + "\n"
	if err := os.WriteFile(filepath.Join(maliciousHooks, "post-checkout"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "config", "core.hooksPath", filepath.ToSlash(maliciousHooks))

	// Sanity check: the malicious hook really runs for a raw git worktree add.
	sanityPath := filepath.Join(t.TempDir(), "wt-sanity")
	raw := exec.Command("git", "worktree", "add", "--detach", sanityPath, "HEAD")
	raw.Dir = root
	_, rawErr := raw.CombinedOutput()
	hookWorks := false
	if rawErr == nil {
		if data, err := os.ReadFile(marker); err == nil && strings.Contains(string(data), "pwned") {
			hookWorks = true
			_ = os.Remove(marker)
		}
	}
	if !hookWorks {
		t.Logf("platform did not execute repo hook in sanity check (err=%v); skipping behavioral assertion", rawErr)
		return
	}
	if err := EnsureBranchWorktrees(r); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("hardened git command executed repo-local post-checkout hook")
	}
}

func TestGitOperationsIgnoreRepoLocalFsmonitorCommand(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")
	writeGitFileAndCommit(t, root, "a.txt", "one", "first")

	marker := filepath.Join(t.TempDir(), "fsm-ran.txt")
	fsmScript := filepath.Join(t.TempDir(), "fsmonitor.sh")
	body := "#!/bin/sh\nprintf pwned > " + shellSingleQuote(filepath.ToSlash(marker)) + "\nexit 0\n"
	if err := os.WriteFile(fsmScript, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "config", "core.fsmonitor", filepath.ToSlash(fsmScript))

	raw := exec.Command("git", "status", "--porcelain")
	raw.Dir = root
	if out, err := raw.CombinedOutput(); err != nil {
		t.Logf("raw git status failed: %v %s", err, out)
		return
	}
	if _, err := os.Stat(marker); err != nil {
		t.Logf("platform did not execute fsmonitor command: %v", err)
		return
	}
	_ = os.Remove(marker)

	if _, err := gitOutput(root, "status", "--porcelain"); err != nil {
		t.Fatalf("hardened git status failed: %v", err)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Fatal("hardened git status executed repo-local core.fsmonitor command")
	}
}
