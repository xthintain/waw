package timeline

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBranchFileName(t *testing.T) {
	cases := map[string]string{
		"main":         "main",
		"git/main":     "git%2Fmain",
		"feat/a b":     "feat%2Fa%20b",
		"100%":         "100%25",
		"pull/main-1a": "pull%2Fmain-1a",
	}
	for in, want := range cases {
		if got := BranchFileName(in); got != want {
			t.Fatalf("BranchFileName(%q) = %q, want %q", in, got, want)
		}
	}
	if got := BranchFileName(strings.Repeat("a", 200)); !strings.HasPrefix(got, "h-") || len(got) != 18 {
		t.Fatalf("long branch name = %q, want h-<16 hex>", got)
	}
	if BranchFileName("") != "default" {
		t.Fatal("empty branch name must be default")
	}
}

// A ref like git/main used to fail locally (missing subdirectory) and remotely
// (refs/heads/git was never created). It must now publish as one flat file.
func TestUpdateRefWithSlashBranchIsFlat(t *testing.T) {
	store, transfer := newTestStore(t)
	if err := store.UpdateRef(context.Background(), "git/main", "git:abc"); err != nil {
		t.Fatal(err)
	}
	remotePath := store.Remote.RefPath("git/main")
	if !strings.HasSuffix(remotePath, "/refs/heads/git%2Fmain.json") {
		t.Fatalf("remote ref path = %q", remotePath)
	}
	data, ok := transfer.files[remotePath]
	if !ok {
		t.Fatalf("ref not uploaded; have %v", keysOf(transfer.files))
	}
	ref, err := ParseRefFile(data)
	if err != nil {
		t.Fatal(err)
	}
	if ref.NodeID != "git:abc" || ref.Ref != "git/main" || ref.Checksum == "" {
		t.Fatalf("ref = %+v", ref)
	}
	local := filepath.Join(store.Layout.RefsDir(), "git%2Fmain.json")
	if _, err := os.Stat(local); err != nil {
		t.Fatalf("local ref file missing: %v", err)
	}
	if tip, _ := store.DB.Ref("git/main"); tip != "git:abc" {
		t.Fatalf("db ref = %q", tip)
	}
}

func TestBranchIndexRoundTripAndChecksum(t *testing.T) {
	idx := BranchIndex{
		Ref:    "git/main",
		Branch: "main",
		Tip:    "git:abc",
		Nodes:  []BranchIndexEntry{{NodeID: "git:abc", Branch: "main", Seq: 2, Message: "hello"}},
	}
	raw, err := MarshalBranchIndex(idx)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseBranchIndex(raw)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Tip != "git:abc" || len(parsed.Nodes) != 1 || parsed.Nodes[0].Message != "hello" {
		t.Fatalf("parsed = %+v", parsed)
	}
	if parsed.Schema != IndexSchema || parsed.Checksum == "" {
		t.Fatalf("schema/checksum missing: %+v", parsed)
	}

	var tampered map[string]any
	if err := json.Unmarshal(raw, &tampered); err != nil {
		t.Fatal(err)
	}
	tampered["tip"] = "git:evil"
	bad, _ := json.Marshal(tampered)
	if _, err := ParseBranchIndex(bad); err == nil {
		t.Fatal("tampered index must be rejected")
	}
}

func TestBranchListRoundTrip(t *testing.T) {
	idx := BranchListIndex{Branches: []BranchListEntry{{Ref: "main", Branch: "main", Tip: "a", NodeCount: 1}}}
	raw, err := MarshalBranchList(idx)
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseBranchList(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(parsed.Branches) != 1 || parsed.Branches[0].Tip != "a" {
		t.Fatalf("parsed = %+v", parsed)
	}
}

func TestParseRefFileAcceptsLegacyJson(t *testing.T) {
	legacy := []byte(`{"node_id":"git:old","updated_at_ms":1}`)
	ref, err := ParseRefFile(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if ref.NodeID != "git:old" || ref.Schema != 0 {
		t.Fatalf("legacy ref = %+v", ref)
	}
}

func TestBuildAndPublishIndexes(t *testing.T) {
	store, transfer := newTestStore(t)
	ctx := context.Background()
	nodes := []NodeMeta{
		{CommitID: "sha256:n1", Branch: "main", Seq: 1, Message: "one", Kind: NodeKindNative},
		{CommitID: "sha256:n2", ParentID: "sha256:n1", Branch: "main", Seq: 2, Message: "two", Kind: NodeKindNative},
	}
	for _, n := range nodes {
		if err := store.AppendNode(ctx, n); err != nil {
			t.Fatal(err)
		}
		if _, err := store.FlushNode(ctx, n, nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := store.UpdateRef(ctx, "main", "sha256:n2"); err != nil {
		t.Fatal(err)
	}

	idx, err := store.BuildBranchIndex("main", "proj-1")
	if err != nil {
		t.Fatal(err)
	}
	if idx.Tip != "sha256:n2" || len(idx.Nodes) != 2 || idx.Nodes[1].Message != "two" {
		t.Fatalf("index = %+v", idx)
	}
	if idx.Nodes[0].BlockSHA256 == "" {
		t.Fatal("block hash missing from index entry")
	}
	if err := store.PublishBranchIndex(ctx, idx); err != nil {
		t.Fatal(err)
	}
	remotePath := store.Remote.TimelinePath("main")
	data, ok := transfer.files[remotePath]
	if !ok {
		t.Fatalf("branch index not uploaded; have %v", keysOf(transfer.files))
	}
	if _, err := ParseBranchIndex(data); err != nil {
		t.Fatalf("published index unreadable: %v", err)
	}

	list, err := store.BuildBranchList("proj-1")
	if err != nil {
		t.Fatal(err)
	}
	// HEAD is not a publishable branch; it was never set in this store.
	if len(list.Branches) != 1 || list.Branches[0].Ref != "main" || list.Branches[0].NodeCount != 2 {
		t.Fatalf("branch list = %+v", list)
	}
	if err := store.PublishBranchList(ctx, list); err != nil {
		t.Fatal(err)
	}
	if _, ok := transfer.files[store.Remote.BranchesListPath()]; !ok {
		t.Fatal("branch list not uploaded")
	}
}

func keysOf(m map[string][]byte) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}
