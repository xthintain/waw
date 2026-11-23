package timeline

import (
	"path/filepath"
	"testing"
)

// A Git pointer node and a native snapshot can share one commit SHA. Lookups
// must tell them apart: the pointer node carries refs and merge edges, the
// native snapshot carries the manifest.
func TestGitAndNativeNodesByTheSameSHAStayDistinct(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.sqlite")
	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	const sha = "1111111111111111111111111111111111111111"
	pointer := NodeMeta{
		CommitID: "git:" + sha, Branch: "main", Seq: 1,
		TimestampMs: 1000, GitSHA: sha, Kind: NodeKindGitCommit,
	}
	native := NodeMeta{
		CommitID: "sha256:native", Branch: "main", Seq: 2,
		TimestampMs: 2000, GitSHA: sha, ManifestOID: "sha256:manifest",
	}
	// Record the native snapshot first so an unordered lookup on git_sha would
	// find it before the pointer node.
	if err := db.RecordNode(native, "segment-n"); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordNode(pointer, "segment-p"); err != nil {
		t.Fatal(err)
	}

	got, err := db.GitNodeByGitSHA(sha)
	if err != nil {
		t.Fatal(err)
	}
	if got.CommitID != pointer.CommitID || got.Kind != NodeKindGitCommit {
		t.Fatalf("git node = %#v", got)
	}
	got, err = db.NativeNodeByGitSHA(sha)
	if err != nil {
		t.Fatal(err)
	}
	if got.CommitID != native.CommitID || got.ManifestOID != native.ManifestOID {
		t.Fatalf("native node = %#v", got)
	}
}

// Databases written before the kind column existed store pointer nodes with an
// empty kind. They are still pointer nodes and refs must not lose them.
func TestGitNodeByGitSHAMatchesLegacyEmptyKindPointer(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.sqlite")
	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	const sha = "2222222222222222222222222222222222222222"
	legacy := NodeMeta{CommitID: "git:" + sha, Branch: "main", Seq: 1, TimestampMs: 1000, GitSHA: sha}
	if err := db.RecordNode(legacy, "segment-l"); err != nil {
		t.Fatal(err)
	}
	got, err := db.GitNodeByGitSHA(sha)
	if err != nil {
		t.Fatal(err)
	}
	if got.CommitID != legacy.CommitID {
		t.Fatalf("legacy pointer not found: %#v", got)
	}
}
