package timeline

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestFlushNodeEmbedsMessageAndKind(t *testing.T) {
	store, _ := newTestStore(t)
	node := NodeMeta{
		CommitID:    "sha256:abc123",
		Branch:      "main",
		Seq:         1,
		Author:      "tester",
		TimestampMs: 1700000000000,
		Message:     "add project files",
		Kind:        NodeKindNative,
	}
	blockID, err := store.FlushNode(context.Background(), node, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(store.Layout.PendingDir(), blockID+".block"))
	if err != nil {
		t.Fatal(err)
	}
	header, ops, _, err := decodeNodeBlock(data)
	if err != nil {
		t.Fatal(err)
	}
	if header.NodeID != node.CommitID || header.ProjectID != "main" {
		t.Fatalf("header = %+v", header)
	}
	meta, err := NodeMetaFromOps(ops)
	if err != nil {
		t.Fatal(err)
	}
	if meta.Message != node.Message {
		t.Fatalf("message = %q, want %q", meta.Message, node.Message)
	}
	if meta.Kind != NodeKindNative {
		t.Fatalf("kind = %q, want %q", meta.Kind, NodeKindNative)
	}
}

func TestFlushNodeEmbedsMergeSources(t *testing.T) {
	store, _ := newTestStore(t)
	node := NodeMeta{
		CommitID:     "merge:abc123",
		ParentID:     "sha256:ours",
		Branch:       "main",
		Seq:          3,
		Message:      "merge feature",
		Kind:         NodeKindNative,
		MergeSources: []string{"sha256:theirs"},
	}
	blockID, err := store.FlushNode(context.Background(), node, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(store.Layout.PendingDir(), blockID+".block"))
	if err != nil {
		t.Fatal(err)
	}
	_, ops, _, err := decodeNodeBlock(data)
	if err != nil {
		t.Fatal(err)
	}
	meta, err := NodeMetaFromOps(ops)
	if err != nil {
		t.Fatal(err)
	}
	if len(meta.MergeSources) != 1 || meta.MergeSources[0] != "sha256:theirs" {
		t.Fatalf("merge sources = %v", meta.MergeSources)
	}
}

func TestNodeMetaFromOpsLegacyBlockHasNoMessage(t *testing.T) {
	ops := []DeltaOp{{Op: OpUpsert, Path: "a.txt", ObjectID: "sha256:1"}}
	meta, err := NodeMetaFromOps(ops)
	if err != nil {
		t.Fatal(err)
	}
	if meta.Message != "" || meta.Kind != "" {
		t.Fatalf("legacy block decoded message=%q kind=%q, want empty", meta.Message, meta.Kind)
	}
}

func TestNodeMetaFromOpsKeepsGitAnchor(t *testing.T) {
	anchor, ok := gitAnchorOp(NodeMeta{GitSHA: "abc", GitParentSHA: "def", ManifestOID: "sha256:x", FormatVersion: 1})
	if !ok {
		t.Fatal("expected git anchor op")
	}
	msg, ok := nodeMetaOp(NodeMeta{Message: "commit", Kind: NodeKindGitCommit})
	if !ok {
		t.Fatal("expected node meta op")
	}
	meta, err := NodeMetaFromOps([]DeltaOp{msg, anchor})
	if err != nil {
		t.Fatal(err)
	}
	if meta.GitSHA != "abc" || meta.GitParentSHA != "def" || meta.ManifestOID != "sha256:x" {
		t.Fatalf("anchor lost: %+v", meta)
	}
	if meta.Message != "commit" || meta.Kind != NodeKindGitCommit {
		t.Fatalf("meta lost: %+v", meta)
	}
}
