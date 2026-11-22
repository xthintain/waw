package bdynd

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestInitInstallsPostCommitHookAndRecordsCommit(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")

	original := filepath.Join(root, ".git", "hooks", "post-commit")
	if err := os.WriteFile(original, []byte("#!/bin/sh\necho original >> .git/original-hook-ran\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(root, ".git", "hooks", "post-commit.bdynd-original")
	mustExist(t, backup)
	hook, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(hook), "bdynd git event hook") {
		t.Fatalf("hook was not replaced: %s", hook)
	}

	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", "a.txt")
	runGit(t, root, "commit", "-m", "first")

	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 || len(events[0].SHA) != 40 || events[0].Branch != "main" {
		t.Fatalf("unexpected events: %+v", events)
	}
	mustExist(t, filepath.Join(root, ".git", "original-hook-ran"))
}

// A tool that installs its own post-commit after bdynd's (this repository's
// auto-push hook does) must not lose either hook: repair keeps the newer hook
// as another .bdynd-original sibling, and the wrapper runs every sibling.
func TestReinstallPreservesEachForeignHookVersion(t *testing.T) {
	root := t.TempDir()
	runGit(t, root, "init", "--initial-branch=main")
	runGit(t, root, "config", "user.name", "Test User")
	runGit(t, root, "config", "user.email", "test@example.com")

	hookPath := filepath.Join(root, ".git", "hooks", "post-commit")
	if err := os.WriteFile(hookPath, []byte("#!/bin/sh\necho a >> .git/hook-a-ran\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	r, err := Init(root, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustExist(t, hookPath+".bdynd-original")

	later := []byte("#!/bin/sh\necho b >> .git/hook-b-ran\n")
	if err := os.WriteFile(hookPath, later, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := InstallGitHooks(root, r); err != nil {
		t.Fatal(err)
	}
	backup := hookPath + ".bdynd-original-2"
	mustExist(t, backup)
	saved, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if string(saved) != string(later) {
		t.Fatalf("newer hook not preserved: %s", saved)
	}

	if err := os.WriteFile(filepath.Join(root, "a.txt"), []byte("v1"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit(t, root, "add", "a.txt")
	runGit(t, root, "commit", "-m", "first")

	mustExist(t, filepath.Join(root, ".git", "hook-a-ran"))
	mustExist(t, filepath.Join(root, ".git", "hook-b-ran"))
	events, err := ReadGitCommitEvents(r)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 1 {
		t.Fatalf("unexpected events: %+v", events)
	}
}

func runGit(t *testing.T, root string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}
