package timeline

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

// DB wraps the local SQLite index for the timeline layer. Prepared statements
// are cached on the struct so repeated node/block writes avoid re-parsing SQL.
type DB struct {
	sql  *sql.DB
	path string

	stmtRecordBlock   *sql.Stmt
	stmtSetBlockState *sql.Stmt
	stmtBlockState    *sql.Stmt
	stmtRecordNode    *sql.Stmt
	stmtImportNode    *sql.Stmt
	stmtUpdateRef     *sql.Stmt
	stmtRecordObject  *sql.Stmt
	stmtNodesByBranch *sql.Stmt
}

func sqliteDSN(path string) string {
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	return "file:" + abs + "?_pragma=busy_timeout(8000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)"
}

// OpenDB opens (or creates) the local timeline index database at path.
func OpenDB(path string) (*DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	handle, err := sql.Open("sqlite", sqliteDSN(path))
	if err != nil {
		return nil, err
	}
	// WAL plus a small pool lets tree reads proceed while an uploader holds
	// only short write statements, not the Baidu HTTP round-trip.
	handle.SetMaxOpenConns(8)
	handle.SetMaxIdleConns(4)
	handle.SetConnMaxLifetime(0)
	db := &DB{sql: handle, path: path}
	if err := db.migrate(); err != nil {
		handle.Close()
		return nil, err
	}
	if err := db.prepare(); err != nil {
		handle.Close()
		return nil, err
	}
	return db, nil
}

func (db *DB) Close() error { return db.sql.Close() }

func (db *DB) prepare() error {
	var err error
	db.stmtRecordBlock, err = db.sql.Prepare(
		`INSERT INTO blocks (id, kind, state, size, sha256, remote_path, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET
		   kind=excluded.kind, state=excluded.state, size=excluded.size,
		   sha256=excluded.sha256, remote_path=excluded.remote_path`)
	if err != nil {
		return fmt.Errorf("prepare RecordBlock: %w", err)
	}
	db.stmtSetBlockState, err = db.sql.Prepare(`UPDATE blocks SET state=? WHERE id=?`)
	if err != nil {
		return fmt.Errorf("prepare SetBlockState: %w", err)
	}
	db.stmtBlockState, err = db.sql.Prepare(`SELECT state FROM blocks WHERE id=?`)
	if err != nil {
		return fmt.Errorf("prepare BlockState: %w", err)
	}
	db.stmtRecordNode, err = db.sql.Prepare(
		`INSERT INTO nodes (node_id, parent_id, branch, seq, block_id, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(node_id) DO UPDATE SET
		   parent_id=excluded.parent_id, branch=excluded.branch, seq=excluded.seq,
		   block_id=excluded.block_id, message=excluded.message, author=excluded.author,
		   timestamp_ms=excluded.timestamp_ms, git_sha=excluded.git_sha,
		   git_parent_sha=excluded.git_parent_sha, manifest_oid=excluded.manifest_oid,
		   format_version=excluded.format_version, kind=excluded.kind`)
	if err != nil {
		return fmt.Errorf("prepare RecordNode: %w", err)
	}
	// Pull imports remote nodes without ever overwriting a local row: local
	// metadata is authoritative for nodes this machine already knows.
	db.stmtImportNode, err = db.sql.Prepare(
		`INSERT INTO nodes (node_id, parent_id, branch, seq, block_id, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		 ON CONFLICT(node_id) DO NOTHING`)
	if err != nil {
		return fmt.Errorf("prepare ImportNode: %w", err)
	}
	db.stmtUpdateRef, err = db.sql.Prepare(
		`INSERT INTO refs (name, node_id, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(name) DO UPDATE SET node_id=excluded.node_id, updated_at=excluded.updated_at`)
	if err != nil {
		return fmt.Errorf("prepare UpdateRef: %w", err)
	}
	db.stmtRecordObject, err = db.sql.Prepare(
		`INSERT INTO objects (oid, size, sha256, block_id, ref_count)
		 VALUES (?, ?, ?, ?, 1)
		 ON CONFLICT(oid) DO UPDATE SET
		   size=excluded.size, sha256=excluded.sha256, block_id=excluded.block_id,
		   ref_count=ref_count+1`)
	if err != nil {
		return fmt.Errorf("prepare RecordObject: %w", err)
	}
	db.stmtNodesByBranch, err = db.sql.Prepare(
		`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind
		 FROM nodes WHERE branch=? ORDER BY seq`)
	if err != nil {
		return fmt.Errorf("prepare NodesByBranch: %w", err)
	}
	return nil
}

func (db *DB) RecordBlock(b BlockMeta) error {
	_, err := db.stmtRecordBlock.Exec(b.ID, string(b.Kind), string(b.State), b.Size, b.SHA256, b.RemotePath, b.CreatedAt.UnixMilli())
	return err
}
func (db *DB) SetBlockState(id string, state BlockState) error {
	_, err := db.stmtSetBlockState.Exec(string(state), id)
	return err
}
func (db *DB) BlockState(id string) (BlockState, error) {
	var state string
	err := db.stmtBlockState.QueryRow(id).Scan(&state)
	if err == sql.ErrNoRows {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return BlockState(state), nil
}

func (db *DB) RecordNode(n NodeMeta, blockID string) error {
	_, err := db.stmtRecordNode.Exec(n.CommitID, n.ParentID, n.Branch, n.Seq, blockID, n.Message, n.Author, n.TimestampMs, n.GitSHA, n.GitParentSHA, n.ManifestOID, n.FormatVersion, n.Kind)
	return err
}

// ImportNode inserts a node only if this machine does not know it yet.
func (db *DB) ImportNode(n NodeMeta, blockID string) error {
	_, err := db.stmtImportNode.Exec(n.CommitID, n.ParentID, n.Branch, n.Seq, blockID, n.Message, n.Author, n.TimestampMs, n.GitSHA, n.GitParentSHA, n.ManifestOID, n.FormatVersion, n.Kind)
	return err
}
func (db *DB) UpdateRef(name, nodeID string, nowMs int64) error {
	_, err := db.stmtUpdateRef.Exec(name, nodeID, nowMs)
	return err
}
func (db *DB) RecordObject(o ObjectRef, blockID string) error {
	_, err := db.stmtRecordObject.Exec(o.ObjectID, o.Size, o.SHA256, blockID)
	return err
}

func (db *DB) NodesByBranch(branch string) ([]NodeMeta, error) {
	rows, err := db.stmtNodesByBranch.Query(branch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []NodeMeta
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}
func (db *DB) LastNodeSeq(branch string) (uint64, error) {
	var seq uint64
	err := db.sql.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM nodes WHERE branch=?`, branch).Scan(&seq)
	return seq, err
}
func (db *DB) NodesAll() ([]NodeMeta, error) {
	rows, err := db.sql.Query(`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind FROM nodes ORDER BY timestamp_ms ASC, seq ASC, node_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []NodeMeta
	for rows.Next() {
		n, err := scanNode(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

func scanNode(sc interface{ Scan(...any) error }) (NodeMeta, error) {
	var n NodeMeta
	err := sc.Scan(&n.CommitID, &n.ParentID, &n.Branch, &n.Seq, &n.Message, &n.Author, &n.TimestampMs, &n.GitSHA, &n.GitParentSHA, &n.ManifestOID, &n.FormatVersion, &n.Kind)
	return n, err
}
func (db *DB) Ping() error { return db.sql.Ping() }
