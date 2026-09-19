package timeline

import "testing"

func TestConversationOpRoundTrip(t *testing.T) {
	oid := ConversationObjectID([]byte(`{"v":1,"uiMessages":[]}`))
	if oid == "" || oid[:7] != "sha256:" {
		t.Fatalf("oid=%q", oid)
	}
	ops := []DeltaOp{
		{Op: OpUpsert, Path: "README.md", ObjectID: "sha256:file"},
		ConversationOp(oid),
	}
	if got := ConversationOIDFromOps(ops); got != oid {
		t.Fatalf("got %q want %q", got, oid)
	}
	if ConversationOIDFromOps(ops[:1]) != "" {
		t.Fatal("expected empty without conversation path")
	}
}

func TestMustForkOnlyWhenParentIsNotLatest(t *testing.T) {
	a := NodeMeta{CommitID: "n1", TimestampMs: 100, Seq: 1, Kind: NodeKindNative}
	b := NodeMeta{CommitID: "n2", ParentID: "n1", TimestampMs: 200, Seq: 2, Kind: NodeKindNative}
	nodes := []NodeMeta{a, b}
	latest := LatestNativeNode(nodes)
	if latest == nil || latest.CommitID != "n2" {
		t.Fatalf("latest=%+v", latest)
	}
	if MustFork(&b, latest) {
		t.Fatal("commit on latest must stay on the same branch")
	}
	if !MustFork(&a, latest) {
		t.Fatal("commit on an older node must always fork")
	}
}

func TestMustForkIgnoresGitPointerHistory(t *testing.T) {
	git := NodeMeta{CommitID: "git:aaa", TimestampMs: 900, Kind: NodeKindGitCommit}
	native := NodeMeta{CommitID: "n1", ParentID: git.CommitID, TimestampMs: 100, Kind: NodeKindNative}
	latest := LatestNativeNode([]NodeMeta{git, native})
	if latest == nil || latest.CommitID != "n1" {
		t.Fatalf("latest native=%+v", latest)
	}
	if MustFork(&git, latest) {
		t.Fatal("first native snapshot on a git parent must not fork")
	}
	if MustFork(&native, latest) {
		t.Fatal("native tip must not fork")
	}
}

func TestForkBranchNameStable(t *testing.T) {
	name := ForkBranchName("feat: 快照时间线", "sha256:abcdef012345")
	if name != "feat-快照时间线-abcdef01" {
		t.Fatalf("name=%q", name)
	}
}
