package timeline

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidateObjectIDRejectsTraversalAndNonHex(t *testing.T) {
	valid := "sha256:" + strings.Repeat("a", 64)
	if err := ValidateObjectID(valid); err != nil {
		t.Fatalf("valid object id rejected: %v", err)
	}
	bad := []string{
		"",
		"../../etc/passwd",
		"sha256:" + strings.Repeat("a", 32) + "/../../" + strings.Repeat("a", 23),
		"sha256:" + strings.Repeat("a", 32) + "\\..\\.." + strings.Repeat("a", 24),
		"sha256:" + strings.Repeat("a", 63),
		"sha256:" + strings.Repeat("a", 65),
		"sha256:" + strings.Repeat("g", 64),
		"sha1:" + strings.Repeat("a", 64),
		"C:/" + strings.Repeat("a", 61),
	}
	for _, oid := range bad {
		if err := ValidateObjectID(oid); err == nil {
			t.Fatalf("ValidateObjectID(%q) = nil, want error", oid)
		}
	}
}

func TestLocalObjectPathRejectsTraversalOID(t *testing.T) {
	store, _ := newTestStore(t)
	victim := filepath.Join(store.Layout.ObjectsDir(), "..", "victim.txt")
	if err := os.MkdirAll(filepath.Dir(victim), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(victim, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, oid := range []string{"../victim.txt", "../../victim.txt", "sha256:../../../victim.txt", ""} {
		if got := store.LocalObjectPath(oid); got != "" {
			t.Fatalf("LocalObjectPath(%q) = %q, want empty", oid, got)
		}
		if _, err := store.ReadContentObject(oid); err == nil {
			t.Fatalf("ReadContentObject(%q) accepted invalid oid", oid)
		}
	}
	if _, err := os.Stat(victim); err != nil {
		t.Fatalf("traversal target was moved or removed: %v", err)
	}
	ref, err := store.WriteContentObject([]byte("payload"), "")
	if err != nil {
		t.Fatal(err)
	}
	if got := store.LocalObjectPath(ref.ObjectID); got == "" {
		t.Fatal("valid object path was not returned")
	}
}

func TestWriteContentObjectRejectsSymlinkDestination(t *testing.T) {
	store, _ := newTestStore(t)
	payload := []byte("object payload")
	oid := ConversationObjectID(payload)
	path := store.Layout.ObjectPath(oid)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, path); err != nil {
		t.Logf("skipping symlink content object assertion: %v", err)
		return
	}
	if _, err := store.WriteContentObject(payload, ""); err == nil {
		t.Fatal("WriteContentObject followed a preplanted symlink")
	}
	got, err := os.ReadFile(outsideFile)
	if err != nil || string(got) != "keep" {
		t.Fatalf("outside file changed: %q err=%v", got, err)
	}
}

func TestWriteContentObjectRejectsSymlinkedObjectsDir(t *testing.T) {
	store, _ := newTestStore(t)
	outsideDir := t.TempDir()
	objectsDir := store.Layout.ObjectsDir()
	if err := os.RemoveAll(objectsDir); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideDir, objectsDir); err != nil {
		t.Logf("skipping symlink objects-dir assertion: %v", err)
		return
	}
	payload := []byte("object payload")
	if _, err := store.WriteContentObject(payload, ""); err == nil {
		t.Fatal("WriteContentObject wrote through a symlinked objects directory")
	}
	entries, err := os.ReadDir(outsideDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("objects leaked into outside dir: %v", entries)
	}
}

func TestEnsureContentObjectRejectsSymlinkDestination(t *testing.T) {
	store, transfer := newTestStore(t)
	payload := []byte("remote payload")
	oid := ConversationObjectID(payload)
	transfer.files[store.Remote.ObjectPath(oid)] = payload
	path := store.Layout.ObjectPath(oid)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, path); err != nil {
		t.Logf("skipping symlink ensure assertion: %v", err)
		return
	}
	if _, err := store.EnsureContentObject(t.Context(), oid); err == nil {
		t.Fatal("EnsureContentObject followed a preplanted symlink")
	}
	got, err := os.ReadFile(outsideFile)
	if err != nil || string(got) != "keep" {
		t.Fatalf("outside file changed: %q err=%v", got, err)
	}
}
