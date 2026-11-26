package bdynd

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"baiduyunStorage/internal/bdynd/timeline"
)

type manifestMemoryTransfer struct {
	files map[string][]byte
}

func (m *manifestMemoryTransfer) UploadFile(_ context.Context, localPath, remotePath string) error {
	data, err := os.ReadFile(localPath)
	if err != nil {
		return err
	}
	m.files[remotePath] = data
	return nil
}

func (m *manifestMemoryTransfer) DownloadFile(_ context.Context, remotePath, localPath string) error {
	data, ok := m.files[remotePath]
	if !ok {
		return os.ErrNotExist
	}
	return os.WriteFile(localPath, data, 0o644)
}

func (m *manifestMemoryTransfer) Exists(_ context.Context, remotePath string) (bool, error) {
	_, ok := m.files[remotePath]
	return ok, nil
}

func (m *manifestMemoryTransfer) ListFiles(_ context.Context, _ string) ([]string, error) {
	return nil, nil
}

func (m *manifestMemoryTransfer) DeleteFiles(_ context.Context, paths []string) error {
	for _, path := range paths {
		delete(m.files, path)
	}
	return nil
}

func TestManifestRestoresMissingObjectsFromRemoteAndPreservesIgnoredPaths(t *testing.T) {
	ctx := context.Background()
	remote := timeline.NewRemoteLayout("/apps/baiduyunStorage/nd/repos/manifest-test")
	transfer := &manifestMemoryTransfer{files: map[string][]byte{}}

	source := t.TempDir()
	r1, err := Init(source, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, source, "src/app.txt", "version one")
	mustWriteManifestFile(t, source, "remove.txt", "remove me")
	mustWriteManifestFile(t, source, "node_modules/ignored.txt", "dependency")
	store1 := mustManifestStore(t, r1, remote, transfer)
	manifestRef, refs, err := CaptureWorkingTreeManifest(r1, store1)
	if err != nil {
		t.Fatal(err)
	}
	if len(refs) != 3 { // two project files plus manifest; node_modules is excluded.
		t.Fatalf("refs = %d, want 3", len(refs))
	}
	for _, ref := range refs {
		local := store1.Layout.ObjectPath(ref.ObjectID)
		if err := transfer.UploadFile(ctx, local, remote.ObjectPath(ref.ObjectID)); err != nil {
			t.Fatal(err)
		}
	}

	target := t.TempDir()
	r2, err := Init(target, InitOptions{})
	if err != nil {
		t.Fatal(err)
	}
	mustWriteManifestFile(t, target, "src/app.txt", "local stale")
	mustWriteManifestFile(t, target, "local-only.txt", "remove")
	mustWriteManifestFile(t, target, "node_modules/keep.txt", "keep dependency")
	store2 := mustManifestStore(t, r2, remote, transfer)
	if err := RestoreWorkingTreeManifest(ctx, r2, store2, manifestRef.ObjectID); err != nil {
		t.Fatal(err)
	}
	mustManifestFileEqual(t, target, "src/app.txt", "version one")
	mustManifestFileEqual(t, target, "remove.txt", "remove me")
	if _, err := os.Stat(filepath.Join(target, "local-only.txt")); !os.IsNotExist(err) {
		t.Fatalf("local-only file should be removed, err=%v", err)
	}
	mustManifestFileEqual(t, target, "node_modules/keep.txt", "keep dependency")
	if _, err := os.Stat(r2.ConfigPath()); err != nil {
		t.Fatalf(".bdynd metadata was modified: %v", err)
	}
}

func TestValidateSnapshotPathRejectsWindowsUnsafeNames(t *testing.T) {
	unsafe := []string{
		"a:b.txt", "a<b.txt", "a>b.txt", `a"b.txt`, "a|b.txt", "a?b.txt", "a*b.txt",
		"CON", "nul.txt", "src/aux/x.txt", "com1.log", "lpt9.txt",
		"trailing.", "trailing ", "src/dir./x.txt",
		"C:/abs.txt", "/abs.txt", `\\server\share\x`, "../escape.txt", "a/../../x",
	}
	for _, path := range unsafe {
		if err := validateSnapshotPath("windows", path); err == nil {
			t.Fatalf("validateSnapshotPath(windows, %q) = nil, want error", path)
		}
	}
	// The same names are legal on POSIX and must not be rejected there.
	if err := validateSnapshotPath("linux", "a:b.txt"); err != nil {
		t.Fatalf("colon is legal on POSIX: %v", err)
	}
	for _, path := range []string{"src/app.txt", ".hidden/file", "COM10.txt", "console.txt", "a b/c.txt"} {
		if err := validateSnapshotPath("windows", path); err != nil {
			t.Fatalf("validateSnapshotPath(windows, %q) = %v, want nil", path, err)
		}
	}
}

func TestSnapshotPathKeyFoldsCaseOnlyOnWindows(t *testing.T) {
	if snapshotPathKey("windows", "A.txt") != snapshotPathKey("windows", "a.txt") {
		t.Fatal("Windows path keys must be case-insensitive")
	}
	if snapshotPathKey("linux", "A.txt") == snapshotPathKey("linux", "a.txt") {
		t.Fatal("POSIX path keys must stay case-sensitive")
	}
}

func mustManifestStore(t *testing.T, r Repo, remote timeline.RemoteLayout, transfer timeline.RemoteTransfer) *timeline.Store {
	t.Helper()
	layout := timeline.NewLayout(filepath.Join(r.Dir, "timeline"))
	store, err := timeline.NewStore(filepath.Join(r.Dir, "timeline", "index.sqlite"), layout, remote, transfer, timeline.DefaultConfig())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if err := store.Init(); err != nil {
		t.Fatal(err)
	}
	return store
}

func mustWriteManifestFile(t *testing.T, root, path, value string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(path))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(value), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustManifestFileEqual(t *testing.T, root, path, want string) {
	t.Helper()
	got, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil || string(got) != want {
		t.Fatalf("%s = %q, err=%v, want %q", path, got, err, want)
	}
}
