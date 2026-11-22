package timeline

import (
	"context"
	"testing"
)

func TestMergeSourcesSurviveStoreAndBranchIndex(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()
	base := NodeMeta{CommitID: "sha256:base", Branch: "main", Seq: 1, Message: "base", Kind: NodeKindNative}
	ours := NodeMeta{CommitID: "sha256:ours", ParentID: base.CommitID, Branch: "main", Seq: 2, Message: "ours", Kind: NodeKindNative}
	theirs := NodeMeta{CommitID: "sha256:theirs", ParentID: base.CommitID, Branch: "feature", Seq: 1, Message: "theirs", Kind: NodeKindNative}
	merge := NodeMeta{
		CommitID: "merge:one", ParentID: ours.CommitID, Branch: "main", Seq: 3, Message: "merge",
		Kind: NodeKindNative, MergeSources: []string{theirs.CommitID},
	}
	for _, node := range []NodeMeta{base, ours, theirs, merge} {
		if err := store.AppendNode(ctx, node); err != nil {
			t.Fatal(err)
		}
		if _, err := store.FlushNode(ctx, node, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.UpdateRef(ctx, "main", merge.CommitID); err != nil {
		t.Fatal(err)
	}

	sources, err := store.DB.MergeSources(merge.CommitID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 1 || sources[0] != theirs.CommitID {
		t.Fatalf("merge sources = %v", sources)
	}
	nodes, err := store.ListAllNodes()
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DB.AttachMergeSources(nodes); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range nodes {
		if node.CommitID == merge.CommitID {
			found = len(node.MergeSources) == 1 && node.MergeSources[0] == theirs.CommitID
		}
	}
	if !found {
		t.Fatalf("AttachMergeSources did not fill the merge edge: %+v", nodes)
	}

	idx, err := store.BuildBranchIndex("main", "project-1")
	if err != nil {
		t.Fatal(err)
	}
	found = false
	for _, entry := range idx.Nodes {
		if entry.NodeID == merge.CommitID {
			found = len(entry.MergeSources) == 1 && entry.MergeSources[0] == theirs.CommitID
		}
	}
	if !found {
		t.Fatalf("branch index lost the merge edge: %+v", idx.Nodes)
	}
}

func TestReRecordingNodeDropsStaleMergeSources(t *testing.T) {
	store, _ := newTestStore(t)
	ctx := context.Background()
	node := NodeMeta{CommitID: "merge:stale", Branch: "main", Seq: 1, Message: "merge", MergeSources: []string{"sha256:other"}}
	if err := store.AppendNode(ctx, node); err != nil {
		t.Fatal(err)
	}
	node.MergeSources = nil
	node.Message = "rewritten"
	if err := store.AppendNode(ctx, node); err != nil {
		t.Fatal(err)
	}
	sources, err := store.DB.MergeSources(node.CommitID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 0 {
		t.Fatalf("stale merge sources = %v", sources)
	}
}

func TestImportNodeKeepsLocalMergeSources(t *testing.T) {
	store, _ := newTestStore(t)
	node := NodeMeta{CommitID: "merge:imported", Branch: "main", Seq: 1, Message: "local", MergeSources: []string{"sha256:local-source"}}
	if err := store.DB.RecordNode(node, "node-"+node.CommitID); err != nil {
		t.Fatal(err)
	}
	if err := store.DB.ImportNode(NodeMeta{CommitID: node.CommitID, Branch: "main", Seq: 1, Message: "remote", MergeSources: []string{"sha256:remote-source"}}, "node-"+node.CommitID); err != nil {
		t.Fatal(err)
	}
	sources, err := store.DB.MergeSources(node.CommitID)
	if err != nil {
		t.Fatal(err)
	}
	if len(sources) != 1 || sources[0] != "sha256:local-source" {
		t.Fatalf("import overwrote local merge sources: %v", sources)
	}
}
