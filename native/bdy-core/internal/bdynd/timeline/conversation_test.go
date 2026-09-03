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
	a := NodeMeta{CommitID: "n1", TimestampMs: 100, Seq: 1}
	b := NodeMeta{CommitID: "n2", ParentID: "n1", TimestampMs: 200, Seq: 2}
	nodes := []NodeMeta{a, b}
	latest := LatestNode(nodes)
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

func TestForkBranchNameStable(t *testing.T) {
	name := ForkBranchName("feat: 快照时间线", "sha256:abcdef012345")
	if name != "feat-快照时间线-abcdef01" {
		t.Fatalf("name=%q", name)
	}
}
