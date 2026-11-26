package timeline

import (
	"database/sql"
	"os"
	"path/filepath"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

// A '#' or '%' in the project path must stay part of the file name: an
// unescaped SQLite URI turns '#' into a fragment, so the index lands in a
// different directory and the project looks freshly imported on every run.
func TestOpenDBHandlesURIReservedCharactersInDirectory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "project#one%two", "index.sqlite")
	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("index was not created at the requested path: %v", err)
	}
	b := NewBlockMeta("archive-main-000001-000002", KindArchive)
	if err := db.RecordBlock(b); err != nil {
		t.Fatal(err)
	}
	if got, err := db.BlockState(b.ID); err != nil || got != StatePending {
		t.Fatalf("state=%q err=%v", got, err)
	}
}

func TestDBRecordBlockAndTransition(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.sqlite")
	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	b := NewBlockMeta("archive-main-000001-000100", KindArchive)
	b.State = StateCreating
	b.Size = 128
	b.SHA256 = "abc"
	b.RemotePath = "/apps/nd/archives/x.pack"
	if err := db.RecordBlock(b); err != nil {
		t.Fatal(err)
	}
	if got, err := db.BlockState("archive-main-000001-000100"); err != nil || got != StateCreating {
		t.Fatalf("state=%q err=%v", got, err)
	}
	if err := db.SetBlockState(b.ID, StateActive); err != nil {
		t.Fatal(err)
	}
	if got, _ := db.BlockState(b.ID); got != StateActive {
		t.Fatalf("after transition state=%q", got)
	}
}

func TestDBRecordNodeRefObject(t *testing.T) {
	path := filepath.Join(t.TempDir(), "index.sqlite")
	db, err := OpenDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	n := NodeMeta{CommitID: "sha256:c1", ParentID: "", Branch: "main", Seq: 1, Message: "first", TimestampMs: 1000}
	if err := db.RecordNode(n, "segment-s1"); err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateRef("main", "sha256:c1", time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	o := ObjectRef{ObjectID: "sha256:o1", Size: 4, SHA256: "data"}
	if err := db.RecordObject(o, "segment-s1"); err != nil {
		t.Fatal(err)
	}

	var seq uint64
	if err := db.sql.QueryRow(`SELECT seq FROM nodes WHERE node_id=?`, "sha256:c1").Scan(&seq); err != nil {
		t.Fatal(err)
	}
	if seq != 1 {
		t.Fatalf("seq=%d", seq)
	}
	var oid string
	if err := db.sql.QueryRow(`SELECT oid FROM objects WHERE oid=?`, "sha256:o1").Scan(&oid); err != nil {
		t.Fatal(err)
	}
}

func TestOpenDBMigratesLegacyNodesBeforeGitSHAIndex(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	legacy, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = legacy.Exec(`CREATE TABLE nodes (
		node_id TEXT PRIMARY KEY,
		parent_id TEXT NOT NULL DEFAULT '',
		branch TEXT NOT NULL DEFAULT '',
		seq INTEGER NOT NULL DEFAULT 0,
		block_id TEXT NOT NULL DEFAULT '',
		message TEXT NOT NULL DEFAULT '',
		author TEXT NOT NULL DEFAULT '',
		timestamp_ms INTEGER NOT NULL DEFAULT 0
	)`)
	if err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	if _, err := legacy.Exec(`INSERT INTO nodes (node_id, branch, seq) VALUES ('legacy-node', 'main', 1)`); err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}

	db, err := OpenDB(path)
	if err != nil {
		t.Fatalf("legacy migration failed: %v", err)
	}
	defer db.Close()
	for _, column := range []string{"git_sha", "git_parent_sha", "manifest_oid", "format_version"} {
		var name string
		if err := db.sql.QueryRow(`SELECT name FROM pragma_table_info('nodes') WHERE name=?`, column).Scan(&name); err != nil {
			t.Fatalf("missing migrated column %s: %v", column, err)
		}
	}
	var indexName string
	if err := db.sql.QueryRow(`SELECT name FROM pragma_index_list('nodes') WHERE name='idx_nodes_git_sha'`).Scan(&indexName); err != nil {
		t.Fatalf("missing git sha index after migration: %v", err)
	}
	nodes, err := db.NodesAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(nodes) != 1 || nodes[0].CommitID != "legacy-node" || nodes[0].GitSHA != "" {
		t.Fatalf("legacy node was not preserved: %#v", nodes)
	}
}
