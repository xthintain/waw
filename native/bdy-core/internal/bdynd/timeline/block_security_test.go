package timeline

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestValidateBlockIDRejectsUnsafePaths(t *testing.T) {
	valid := []string{
		"node-sha256:abcdef",
		"node-git:deadbeef",
		"archive-main-000001-000100",
		"segment-git_main-000001-000002",
		"checkpoint-main-000001",
		"node-abc_def-123",
	}
	for _, id := range valid {
		if err := ValidateBlockID(id); err != nil {
			t.Fatalf("ValidateBlockID(%q) = %v", id, err)
		}
	}
	bad := []string{
		"",
		".",
		"..",
		"../escape",
		"a..b",
		"a/b",
		"a\\b",
		"/absolute",
		"C:/absolute",
		"C:relative",
		"a\x00b",
		"a\nb",
		"a\x7fb",
	}
	for _, id := range bad {
		if err := ValidateBlockID(id); err == nil {
			t.Fatalf("ValidateBlockID(%q) = nil, want error", id)
		}
	}
}

func TestFindLocalBlockRejectsTraversal(t *testing.T) {
	store, _ := newTestStore(t)
	victim := filepath.Join(store.Layout.Root, "victim.block")
	if err := os.WriteFile(victim, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"../victim", "..\\victim", "/victim", "a/b", "a\\b", "..", "a..b", "a\x00b"} {
		if got := store.findLocalBlock(id); got != "" {
			t.Fatalf("findLocalBlock(%q) = %q, want empty", id, got)
		}
	}
	if got, err := os.ReadFile(victim); err != nil || string(got) != "keep" {
		t.Fatalf("traversal target changed: %q err=%v", got, err)
	}
}

func TestFindLocalBlockLegacyRequiresMatchingHash(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("legacy colon file names cannot be created on Windows")
	}
	store, _ := newTestStore(t)
	id := "node-sha256:legacy"
	payload := []byte("legacy payload")
	legacy := filepath.Join(store.Layout.PendingDir(), id+".block")
	if err := os.WriteFile(legacy, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	meta := NewBlockMeta(id, KindNode)
	meta.State = StateActive
	meta.SHA256 = HashBytes([]byte("different"))
	if err := store.DB.RecordBlock(meta); err != nil {
		t.Fatal(err)
	}
	if got := store.findLocalBlock(id); got != "" {
		t.Fatalf("legacy block with mismatched hash accepted: %q", got)
	}
	if _, err := os.Stat(legacy); err != nil {
		t.Fatalf("unverified legacy block was renamed/removed: %v", err)
	}
	if _, err := store.DB.sql.Exec(`UPDATE blocks SET sha256=? WHERE id=?`, HashBytes(payload), id); err != nil {
		t.Fatal(err)
	}
	found := store.findLocalBlock(id)
	if found == "" {
		t.Fatal("verified legacy block not found")
	}
	encoded := store.pendingBlockPath(id)
	if found != encoded {
		t.Fatalf("found=%q want encoded %q", found, encoded)
	}
	if _, err := os.Stat(legacy); !os.IsNotExist(err) {
		t.Fatalf("legacy block still exists: %v", err)
	}
}

func TestUploadAndDownloadRequireRecordedHash(t *testing.T) {
	store, transfer := newTestStore(t)
	ctx := context.Background()
	id := "node-sha256:missinghash"
	payload := []byte("block bytes")
	localPath := store.pendingBlockPath(id)
	if err := os.MkdirAll(filepath.Dir(localPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(localPath, payload, 0o644); err != nil {
		t.Fatal(err)
	}
	meta := NewBlockMeta(id, KindNode)
	meta.State = StateActive
	if err := store.DB.RecordBlock(meta); err != nil {
		t.Fatal(err)
	}
	if err := store.UploadBlock(ctx, id); err == nil || !strings.Contains(err.Error(), "missing recorded hash") {
		t.Fatalf("UploadBlock err=%v", err)
	}
	if len(transfer.files) != 0 {
		t.Fatalf("uploaded despite missing hash: %v", keysOf(transfer.files))
	}
	if _, err := store.DownloadBlock(ctx, id); err == nil || !strings.Contains(err.Error(), "missing recorded hash") {
		t.Fatalf("DownloadBlock err=%v", err)
	}
	if len(transfer.files) != 0 {
		t.Fatalf("downloaded despite missing hash: %v", keysOf(transfer.files))
	}
}

func TestDownloadBlockVerifiesHashAndRefusesNonRegularTarget(t *testing.T) {
	store, transfer := newTestStore(t)
	ctx := context.Background()
	id := "node-sha256:download"
	payload := []byte("good payload")
	meta := NewBlockMeta(id, KindNode)
	meta.State = StateActive
	meta.SHA256 = HashBytes(payload)
	if err := store.DB.RecordBlock(meta); err != nil {
		t.Fatal(err)
	}
	remotePath := store.remotePathFor(id, StateActive)
	if remotePath == "" {
		t.Fatal("no remote path for valid block")
	}
	target := filepath.Join(store.Layout.CacheDir(), LocalFileName(id)+".pack")

	transfer.files[remotePath] = []byte("corrupt payload")
	if _, err := store.DownloadBlock(ctx, id); err == nil || !strings.Contains(err.Error(), "hash mismatch") {
		t.Fatalf("expected hash mismatch, got %v", err)
	}
	if _, err := os.Stat(target); !os.IsNotExist(err) {
		t.Fatalf("corrupt download left target behind: %v", err)
	}
	entries, err := os.ReadDir(store.Layout.CacheDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".bdy-download-") {
			t.Fatalf("temporary download left behind: %s", e.Name())
		}
	}

	if err := os.MkdirAll(target, 0o755); err != nil {
		t.Fatal(err)
	}
	transfer.files[remotePath] = payload
	if _, err := store.DownloadBlock(ctx, id); err == nil || !strings.Contains(err.Error(), "non-regular") {
		t.Fatalf("expected non-regular refusal, got %v", err)
	}
	if info, err := os.Lstat(target); err != nil || !info.IsDir() {
		t.Fatalf("preplanted directory was replaced: info=%v err=%v", info, err)
	}
	if err := os.RemoveAll(target); err != nil {
		t.Fatal(err)
	}
	got, err := store.DownloadBlock(ctx, id)
	if err != nil {
		t.Fatal(err)
	}
	if got != target {
		t.Fatalf("downloaded path=%q want %q", got, target)
	}
	data, err := os.ReadFile(got)
	if err != nil || string(data) != string(payload) {
		t.Fatalf("downloaded data=%q err=%v", data, err)
	}
}

func TestRemotePathsAndObjectPathsRejectTraversal(t *testing.T) {
	remote := NewRemoteLayout("/apps/baiduyunStorage/nd/repos/demo")
	for _, fn := range []struct {
		name string
		path func(string) string
	}{
		{"archive", remote.ArchivePackPath},
		{"archive-index", remote.ArchiveIndexPath},
		{"checkpoint", remote.CheckpointPackPath},
	} {
		got := fn.path("../evil/x")
		if !strings.HasPrefix(got, remote.Root+"/") {
			t.Fatalf("%s escaped root: %q", fn.name, got)
		}
		base := got[strings.LastIndex(got, "/")+1:]
		if strings.Contains(got, "..") || strings.ContainsAny(base, "/\\") {
			t.Fatalf("%s kept traversal: %q", fn.name, got)
		}
	}

	store, _ := newTestStore(t)
	for _, id := range []string{"../evil", "..\\evil", "node-../../evil", "node-a/b", "node-a\\b", ""} {
		if got := store.remotePathFor(id, StateActive); got != "" {
			t.Fatalf("remotePathFor(%q) = %q, want empty", id, got)
		}
	}

	validOID := "sha256:" + strings.Repeat("a", 64)
	if got := store.Layout.LegacyObjectPath(validOID); got == "" {
		t.Fatal("valid legacy object path was rejected")
	}
	for _, oid := range []string{"../victim", "sha256:../../victim", "", "sha256:"} {
		if got := store.Layout.LegacyObjectPath(oid); got != "" {
			t.Fatalf("LegacyObjectPath(%q) = %q, want empty", oid, got)
		}
		if got := remote.ObjectPath(oid); got != "" {
			t.Fatalf("ObjectPath(%q) = %q, want empty", oid, got)
		}
	}
}

func TestParseBranchIndexRejectsMaliciousNodeIDs(t *testing.T) {
	base := BranchIndex{
		Ref:    "git/main",
		Branch: "main",
		Tip:    "git:abc",
		Nodes:  []BranchIndexEntry{{NodeID: "git:abc", Branch: "main", Seq: 1}},
	}
	raw, err := MarshalBranchIndex(base)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseBranchIndex(raw); err != nil {
		t.Fatalf("valid index rejected: %v", err)
	}
	for _, nodeID := range []string{"", "../evil", "a/b", "a\\b", "..", "x\x00y"} {
		idx := base
		idx.Nodes = []BranchIndexEntry{{NodeID: nodeID, Branch: "main", Seq: 1}}
		raw, err := MarshalBranchIndex(idx)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ParseBranchIndex(raw); err == nil {
			t.Fatalf("ParseBranchIndex accepted nodeId %q", nodeID)
		}
	}
	badTip := base
	badTip.Tip = "../evil"
	raw, err = MarshalBranchIndex(badTip)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseBranchIndex(raw); err == nil {
		t.Fatal("ParseBranchIndex accepted traversal tip")
	}
}

func TestBlockIDSanitizesProjectComponent(t *testing.T) {
	for _, kind := range []Kind{KindArchive, KindSegment, KindCheckpoint} {
		id := BlockID(kind, "../../git\\main\x00", 1, 2)
		if id == "" {
			t.Fatalf("BlockID(%s) empty", kind)
		}
		if err := ValidateBlockID(id); err != nil {
			t.Fatalf("BlockID(%s,%q) invalid: %v", kind, id, err)
		}
		if strings.ContainsAny(id, `/\`) || strings.Contains(id, "..") {
			t.Fatalf("BlockID(%s) kept traversal: %q", kind, id)
		}
	}
}
