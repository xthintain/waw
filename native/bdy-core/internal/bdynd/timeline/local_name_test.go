package timeline

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestLocalFileNameEncodesPathAndWindowsIllegalCharacters(t *testing.T) {
	cases := []struct{ in, want string }{
		{"sha256:abcd", "sha256_abcd"},
		{"node-sha256:abcd", "node-sha256_abcd"},
		{"node-git:deadbeef", "node-git_deadbeef"},
		{"merge:abc", "merge_abc"},
		{"segment-git/main-000001-000002", "segment-git_main-000001-000002"},
		{"archive-main-000001-000100", "archive-main-000001-000100"},
	}
	for _, tc := range cases {
		if got := LocalFileName(tc.in); got != tc.want {
			t.Fatalf("LocalFileName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// The base name must be writable on every host. Before encoding, a Windows
// write of "sha256:abc" silently lands on an NTFS alternate data stream and the
// following rename fails with "The parameter is incorrect".
func TestObjectPathBaseNameIsWritableAndRenamable(t *testing.T) {
	layout := NewLayout(t.TempDir())
	path := layout.ObjectPath("sha256:abcdef")
	if base := filepath.Base(path); strings.ContainsAny(base, `:\/`) {
		t.Fatalf("object base name still contains a separator or colon: %q", base)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte("payload"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(tmp, path); err != nil {
		t.Fatalf("rename to encoded object path: %v", err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "payload" {
		t.Fatalf("read back = %q, err = %v", got, err)
	}
}

func TestReadContentObjectMigratesLegacyObjectName(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("legacy colon file names cannot be represented on Windows")
	}
	store, _ := newTestStore(t)
	payload := []byte(`{"legacy":true}`)
	oid := ConversationObjectID(payload)
	legacy := store.Layout.LegacyObjectPath(oid)
	if err := os.MkdirAll(filepath.Dir(legacy), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacy, payload, 0o644); err != nil {
		t.Fatal(err)
	}

	got, err := store.ReadContentObject(oid)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(payload) {
		t.Fatalf("read = %q", got)
	}
	if _, err := os.Stat(store.Layout.ObjectPath(oid)); err != nil {
		t.Fatalf("legacy object was not migrated to the encoded name: %v", err)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Fatalf("legacy object still exists after migration, err=%v", err)
	}
}

// A raw `node-sha256:<hex>.block` name only exists on a POSIX host; Windows
// cannot create it at all, so the fallback is verified where it can exist.
func TestFindLocalBlockMigratesLegacyNodeName(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("legacy colon file names cannot be created on Windows")
	}
	store, _ := newTestStore(t)
	id := "node-sha256:abc"
	legacy := filepath.Join(store.Layout.PendingDir(), id+".block")
	if err := os.WriteFile(legacy, []byte("block"), 0o644); err != nil {
		t.Fatal(err)
	}
	meta := NewBlockMeta(id, KindNode)
	meta.State = StateActive
	meta.SHA256 = HashBytes([]byte("block"))
	if err := store.DB.RecordBlock(meta); err != nil {
		t.Fatal(err)
	}

	found := store.findLocalBlock(id)
	if found == "" {
		t.Fatal("legacy node block was not found")
	}
	encoded := store.pendingBlockPath(id)
	data, err := os.ReadFile(encoded)
	if err != nil || string(data) != "block" {
		t.Fatalf("encoded block = %q, err=%v", data, err)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Fatalf("legacy block still exists after migration, err=%v", err)
	}
}
