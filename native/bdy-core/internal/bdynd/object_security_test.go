package bdynd

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOidHashRejectsNonHexAndTraversalOIDs(t *testing.T) {
	ok := oidPrefixSHA256 + strings.Repeat("a", 64)
	if _, err := oidHash(ok); err != nil {
		t.Fatalf("valid oid rejected: %v", err)
	}
	bad := []string{
		"sha256:" + strings.Repeat("g", 64),
		"sha256:" + strings.Repeat("a", 63) + "/",
		"sha256:" + strings.Repeat("a", 32) + "/../" + strings.Repeat("a", 28),
		"sha256:" + strings.Repeat("a", 62) + "..",
		"../sha256:" + strings.Repeat("a", 62),
	}
	for _, oid := range bad {
		if _, err := oidHash(oid); err == nil {
			t.Fatalf("oidHash(%q) accepted unsafe oid", oid)
		}
	}
	r := newTestRepo(t)
	for _, oid := range bad {
		if _, err := ReadBlob(r, oid); err == nil {
			t.Fatalf("ReadBlob(%q) accepted unsafe oid", oid)
		}
	}
}

func TestCheckoutTreeRejectsUnsafeEntryPathsAndSymlinks(t *testing.T) {
	r := newTestRepo(t)
	blobOID, err := WriteBlob(r, []byte("evil"))
	if err != nil {
		t.Fatal(err)
	}
	unsafe := []string{
		"../escape.txt", ".git/hooks/post-commit", ".bdynd/config.json",
		"/abs.txt", "sub/../../escape.txt", "node_modules/pkg/index.js",
	}
	for _, path := range unsafe {
		treeOID, err := WriteTree(r, []IndexEntry{{Path: path, Kind: KindBlob, OID: blobOID, Size: 4}})
		if err != nil {
			t.Fatal(err)
		}
		if err := CheckoutTree(r, treeOID); err == nil {
			t.Fatalf("CheckoutTree accepted unsafe path %q", path)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(r.Root), "escape.txt")); !os.IsNotExist(err) {
		t.Fatalf("traversal wrote outside project: %v", err)
	}

	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(r.Root, "link.txt")
	if err := os.Symlink(outsideFile, linkPath); err != nil {
		t.Logf("skipping symlink checkout assertion: %v", err)
		return
	}
	treeOID, err := WriteTree(r, []IndexEntry{{Path: "link.txt", Kind: KindBlob, OID: blobOID, Size: 4}})
	if err != nil {
		t.Fatal(err)
	}
	if err := CheckoutTree(r, treeOID); err == nil {
		t.Fatal("CheckoutTree must refuse writing through a symlink")
	}
	data, err := os.ReadFile(outsideFile)
	if err != nil || string(data) != "keep" {
		t.Fatalf("outside file changed: %q err=%v", data, err)
	}
}

func TestReadBlobRejectsSymlinkedObject(t *testing.T) {
	r := newTestRepo(t)
	outsideFile := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	oid := oidPrefixSHA256 + strings.Repeat("b", 64)
	path, err := blobPath(r, oid)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, path); err != nil {
		t.Logf("skipping symlink object assertion: %v", err)
		return
	}
	if _, err := ReadBlob(r, oid); err == nil {
		t.Fatal("ReadBlob followed a symlinked object")
	}
}

func TestStoreLFSFileRejectsPreplantedSymlink(t *testing.T) {
	r := newTestRepo(t)
	data := []byte("lfs payload")
	src := filepath.Join(r.Root, "large.bin")
	if err := os.WriteFile(src, data, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	oid := oidPrefixSHA256 + hex.EncodeToString(sum[:])
	dest := LFSObjectPath(r, oid)
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(t.TempDir(), "victim.txt")
	if err := os.WriteFile(outsideFile, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, dest); err != nil {
		t.Logf("skipping LFS symlink assertion: %v", err)
		return
	}
	if _, err := StoreLFSFile(r, src); err == nil {
		t.Fatal("StoreLFSFile must refuse a symlinked destination")
	}
	got, err := os.ReadFile(outsideFile)
	if err != nil || string(got) != "keep" {
		t.Fatalf("outside file changed: %q err=%v", got, err)
	}
}
