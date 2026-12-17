package bdynd

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidateSnapshotPathRejectsControlCharacters(t *testing.T) {
	for _, path := range []string{"a\x00b", "a\nb", "a\rb", "a\tb", "a\x1fb", "a\x7fb"} {
		if err := validateSnapshotPath("linux", path); err == nil {
			t.Fatalf("validateSnapshotPath(linux, %q) = nil, want error", path)
		}
		if err := validateSnapshotPath("windows", path); err == nil {
			t.Fatalf("validateSnapshotPath(windows, %q) = nil, want error", path)
		}
	}
}

func TestValidateRestorePathRejectsProtectedAndIgnoredPaths(t *testing.T) {
	protected := []string{
		".git", ".git/config", ".git/hooks/post-commit", "sub/.git/config",
		".bdynd", ".bdynd/restore-transaction.json", "sub/.bdynd/config.json",
		".GIT/config", ".BDYND/config.json",
		"node_modules/pkg/index.js", "dist/bundle.js", ".waw/conversation.json",
		"../escape.txt", "/abs.txt", `C:/abs.txt`, `\\server\share\x`,
	}
	for _, path := range protected {
		if _, err := ValidateRestorePath("windows", path, IgnoreMatcher{}); err == nil {
			t.Fatalf("ValidateRestorePath(windows, %q) = nil, want error", path)
		}
	}
	ignore := IgnoreMatcher{patterns: []ignorePattern{{raw: "*.secret"}}}
	if _, err := ValidateRestorePath("linux", "dir/a.secret", ignore); err == nil {
		t.Fatal("path matched by ignore file must be rejected")
	}
	for _, path := range []string{"src/app.txt", "a b/c.txt", ".hidden/file"} {
		if _, err := ValidateRestorePath("windows", path, IgnoreMatcher{}); err != nil {
			t.Fatalf("ValidateRestorePath(windows, %q) = %v, want nil", path, err)
		}
	}
}

func TestEnsureNoSymlinkComponentsRejectsEscapes(t *testing.T) {
	root := t.TempDir()
	for _, rel := range []string{"../outside.txt", "/abs.txt", `C:\abs.txt`, "a/../../outside.txt"} {
		if err := EnsureNoSymlinkComponents(root, rel); err == nil {
			t.Fatalf("EnsureNoSymlinkComponents(%q) = nil, want error", rel)
		}
	}
	if err := EnsureNoSymlinkComponents(root, "dir/new-file.txt"); err != nil {
		t.Fatalf("missing path components should be allowed: %v", err)
	}
	writeFile(t, filepath.Join(root, "not-a-dir"), "x")
	if err := EnsureNoSymlinkComponents(root, "not-a-dir/child.txt"); err == nil {
		t.Fatal("non-directory parent component must be rejected")
	}
}

func TestEnsureNoSymlinkComponentsRejectsSymlinks(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
		t.Logf("skipping symlink assertion: %v", err)
		return
	}
	if err := EnsureNoSymlinkComponents(root, "link"); err == nil {
		t.Fatal("symlink leaf must be rejected")
	}
	if err := EnsureNoSymlinkComponents(root, "link/file.txt"); err == nil {
		t.Fatal("symlink parent must be rejected")
	}
}

func TestWriteFileNoFollowRefusesSymlinkDestination(t *testing.T) {
	root := t.TempDir()
	outside := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outside, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "victim.txt")
	if err := os.Symlink(outside, link); err != nil {
		t.Logf("skipping symlink assertion: %v", err)
		return
	}
	if err := WriteFileNoFollow(root, "victim.txt", []byte("evil"), 0o644); err == nil {
		t.Fatal("write through symlink destination must fail")
	}
	data, err := os.ReadFile(outside)
	if err != nil || string(data) != "keep" {
		t.Fatalf("outside file changed: %q err=%v", data, err)
	}
}
