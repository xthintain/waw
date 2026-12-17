package main

import (
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd"
)

func TestWriteMergeMarkersRejectsProtectedAndTraversalPaths(t *testing.T) {
	root := t.TempDir()
	r, err := bdynd.Init(root, bdynd.InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	hooksDir := filepath.Join(root, ".git", "hooks")
	if err := os.MkdirAll(hooksDir, 0o755); err != nil {
		t.Fatal(err)
	}
	hookPath := filepath.Join(hooksDir, "post-commit")
	if err := os.WriteFile(hookPath, []byte("#!/bin/sh\necho original\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	cases := []string{
		".git/hooks/post-commit",
		".bdynd/config.json",
		"../escape.txt",
		"node_modules/pkg/index.js",
		"/abs.txt",
	}
	for _, path := range cases {
		file := mergedFile{
			Path:  path,
			Entry: &bdynd.SnapshotFileEntry{Path: path, Mode: 0o755},
			Data:  []byte("evil"),
		}
		if err := writeMergeMarkers(r, []mergedFile{file}); err == nil {
			t.Fatalf("writeMergeMarkers accepted unsafe path %q", path)
		}
	}
	data, err := os.ReadFile(hookPath)
	if err != nil || string(data) != "#!/bin/sh\necho original\n" {
		t.Fatalf("protected hook was modified: %q err=%v", data, err)
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(root), "escape.txt")); !os.IsNotExist(err) {
		t.Fatalf("traversal created file outside project: %v", err)
	}
}

func TestWriteMergeMarkersRejectsSymlinkAndStillWritesRegularFile(t *testing.T) {
	root := t.TempDir()
	r, err := bdynd.Init(root, bdynd.InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(root, "link.txt")
	if err := os.Symlink(outsideFile, linkPath); err != nil {
		t.Logf("skipping symlink merge assertion: %v", err)
	} else {
		file := mergedFile{
			Path:  "link.txt",
			Entry: &bdynd.SnapshotFileEntry{Path: "link.txt", Mode: 0o644},
			Data:  []byte("evil"),
		}
		if err := writeMergeMarkers(r, []mergedFile{file}); err == nil {
			t.Fatal("writeMergeMarkers followed a symlink")
		}
		if got, err := os.ReadFile(outsideFile); err != nil || string(got) != "keep" {
			t.Fatalf("outside file changed: %q err=%v", got, err)
		}
		del := mergedFile{Path: "link.txt", Entry: nil}
		if err := writeMergeMarkers(r, []mergedFile{del}); err == nil {
			t.Fatal("writeMergeMarkers deleted through a symlink path")
		}
		if _, err := os.Lstat(linkPath); err != nil {
			t.Fatalf("symlink was removed: %v", err)
		}
	}
	normal := mergedFile{
		Path:  "src/ok.txt",
		Entry: &bdynd.SnapshotFileEntry{Path: "src/ok.txt", Mode: 0o644},
		Data:  []byte("ok"),
	}
	if err := writeMergeMarkers(r, []mergedFile{normal}); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(root, "src", "ok.txt"))
	if err != nil || string(got) != "ok" {
		t.Fatalf("normal merge write failed: %q err=%v", got, err)
	}
}
