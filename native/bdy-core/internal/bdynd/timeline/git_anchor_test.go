package timeline

import (
	"context"
	"os"
	"reflect"
	"testing"
)

func TestFlushNodePersistsGitAnchorInsideNodeBlock(t *testing.T) {
	store, _ := newTestStore(t)
	node := NodeMeta{
		CommitID:      "git:abc123",
		Branch:        "main",
		Seq:           1,
		TimestampMs:   1000,
		GitSHA:        "abc123",
		GitParentSHA:  "def456",
		ManifestOID:   "sha256:manifest",
		FormatVersion: 1,
	}
	blockID, err := store.FlushNode(context.Background(), node, []DeltaOp{{Op: OpUpsert, Path: "src/main.go", ObjectID: "sha256:file"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(store.findLocalBlock(blockID))
	if err != nil {
		t.Fatal(err)
	}
	_, ops, _, err := decodeNodeBlock(data)
	if err != nil {
		t.Fatal(err)
	}
	anchor, err := GitAnchorFromOps(ops)
	if err != nil {
		t.Fatal(err)
	}
	if anchor.GitSHA != node.GitSHA || anchor.GitParentSHA != node.GitParentSHA || anchor.ManifestOID != node.ManifestOID || anchor.FormatVersion != node.FormatVersion {
		t.Fatalf("anchor = %+v, want %+v", anchor, node)
	}
	for _, op := range ops {
		if op.Op == OpAttr && op.Path == GitAnchorPath {
			continue
		}
		if op.Path == GitAnchorPath {
			t.Fatalf("reserved Git anchor was encoded as a worktree operation: %+v", op)
		}
	}
}

func TestGitAnchorFromOpsAcceptsLegacyNodeBlocks(t *testing.T) {
	anchor, err := GitAnchorFromOps([]DeltaOp{{Op: OpUpsert, Path: "a.txt", ObjectID: "sha256:file"}})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(anchor, NodeMeta{}) {
		t.Fatalf("legacy node unexpectedly has anchor: %+v", anchor)
	}
}
