package timeline

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// This file adds the query surface the lifecycle operations (verify / restore /
// repack / checkpoint / prune) need on top of the core DB statements defined in
// db.go. It deliberately does not change the schema: every query here works
// against the four core tables (blocks / nodes / refs / objects).

// BlocksByState returns block ids of a given lifecycle state, ordered by id.
func (db *DB) BlocksByState(state BlockState) ([]string, error) {
	rows, err := db.sql.Query(`SELECT id FROM blocks WHERE state=? ORDER BY id`, string(state))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// Block returns the full metadata row for a block id.
func (db *DB) Block(id string) (BlockMeta, error) {
	var b BlockMeta
	var kind, state string
	var createdMs int64
	err := db.sql.QueryRow(
		`SELECT id, kind, state, size, sha256, remote_path, created_at FROM blocks WHERE id=?`, id,
	).Scan(&b.ID, &kind, &state, &b.Size, &b.SHA256, &b.RemotePath, &createdMs)
	if err == nil {
		b.CreatedAt = time.UnixMilli(createdMs)
	}
	if err != nil {
		if err == sql.ErrNoRows {
			return BlockMeta{}, fmt.Errorf("block %s not found", id)
		}
		return BlockMeta{}, err
	}
	b.Kind = Kind(kind)
	b.State = BlockState(state)
	return b, nil
}

// BlockMetaMap loads block metadata for many ids in batched queries to avoid
// N+1 lookups when building branch indexes.
func (db *DB) BlockMetaMap(ids []string) (map[string]BlockMeta, error) {
	out := make(map[string]BlockMeta, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	const batchSize = 500
	for start := 0; start < len(ids); start += batchSize {
		end := start + batchSize
		if end > len(ids) {
			end = len(ids)
		}
		batch := ids[start:end]
		placeholders := strings.Repeat("?,", len(batch))
		placeholders = placeholders[:len(placeholders)-1]
		args := make([]any, len(batch))
		for i, id := range batch {
			args[i] = id
		}
		rows, err := db.sql.Query(
			`SELECT id, kind, state, size, sha256, remote_path, created_at FROM blocks WHERE id IN (`+placeholders+`)`,
			args...,
		)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var b BlockMeta
			var kind, state string
			var createdMs int64
			if err := rows.Scan(&b.ID, &kind, &state, &b.Size, &b.SHA256, &b.RemotePath, &createdMs); err != nil {
				_ = rows.Close()
				return nil, err
			}
			b.Kind = Kind(kind)
			b.State = BlockState(state)
			b.CreatedAt = time.UnixMilli(createdMs)
			out[b.ID] = b
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, err
		}
		_ = rows.Close()
	}
	return out, nil
}

// BlockKind returns the kind of a block, or "" if unknown.
func (db *DB) BlockKind(id string) (Kind, error) {
	var kind string
	err := db.sql.QueryRow(`SELECT kind FROM blocks WHERE id=?`, id).Scan(&kind)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	return Kind(kind), nil
}

// ObjectsForBlock returns all object rows referencing the given block.
func (db *DB) ObjectsForBlock(blockID string) ([]ObjectRef, error) {
	rows, err := db.sql.Query(
		`SELECT oid, size, sha256 FROM objects WHERE block_id=?`, blockID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []ObjectRef
	for rows.Next() {
		var r ObjectRef
		if err := rows.Scan(&r.ObjectID, &r.Size, &r.SHA256); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// NodeBlockID returns the block id recorded for a node, or "" if none.
func (db *DB) NodeBlockID(nodeID string) (string, error) {
	var blockID string
	err := db.sql.QueryRow(`SELECT block_id FROM nodes WHERE node_id=?`, nodeID).Scan(&blockID)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	return blockID, nil
}

// NodeByGitSHA returns the timeline node anchored to a real Git commit SHA.
// Legacy bdynd-only nodes have an empty git_sha and are never returned.
func (db *DB) NodeByGitSHA(sha string) (NodeMeta, error) {
	var n NodeMeta
	err := db.sql.QueryRow(`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind FROM nodes WHERE git_sha=? LIMIT 1`, sha).Scan(
		&n.CommitID, &n.ParentID, &n.Branch, &n.Seq, &n.Message, &n.Author,
		&n.TimestampMs, &n.GitSHA, &n.GitParentSHA, &n.ManifestOID, &n.FormatVersion, &n.Kind,
	)
	if err == sql.ErrNoRows {
		return NodeMeta{}, nil
	}
	return n, err
}

// NativeNodeByGitSHA returns the engineering-tree node anchored to a Git
// commit. Several nodes may share one Git SHA (a Git pointer node plus native
// snapshots taken at that commit); only native rows are returned here. Legacy
// rows predate the kind column and carry an empty kind, so they match too.
func (db *DB) NativeNodeByGitSHA(sha string) (NodeMeta, error) {
	row := db.sql.QueryRow(`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind FROM nodes WHERE git_sha=? AND kind <> ? ORDER BY timestamp_ms DESC LIMIT 1`, sha, NodeKindGitCommit)
	n, err := scanNode(row)
	if err == sql.ErrNoRows {
		return NodeMeta{}, nil
	}
	return n, err
}

// GitNodeByGitSHA returns the Git pointer node for a commit, ignoring native
// snapshots anchored to the same SHA. Rows written before the kind column
// existed carry an empty kind; their pointer nodes are recognisable by the
// `git:<sha>` node id and still match.
func (db *DB) GitNodeByGitSHA(sha string) (NodeMeta, error) {
	row := db.sql.QueryRow(`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind FROM nodes WHERE git_sha=? AND (kind=? OR (kind='' AND node_id LIKE 'git:%')) LIMIT 1`, sha, NodeKindGitCommit)
	n, err := scanNode(row)
	if err == sql.ErrNoRows {
		return NodeMeta{}, nil
	}
	return n, err
}

// RefEntry is one row of the local refs table.
type RefEntry struct {
	Name        string
	NodeID      string
	UpdatedAtMs int64
}

// RefsAll returns every local ref, including HEAD and "git/<branch>" refs.
func (db *DB) RefsAll() ([]RefEntry, error) {
	rows, err := db.sql.Query(`SELECT name, node_id, updated_at FROM refs ORDER BY name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []RefEntry
	for rows.Next() {
		var r RefEntry
		if err := rows.Scan(&r.Name, &r.NodeID, &r.UpdatedAtMs); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// NodeByID returns one node row, or an empty NodeMeta when it is unknown.
func (db *DB) NodeByID(nodeID string) (NodeMeta, error) {
	row := db.sql.QueryRow(`SELECT node_id, parent_id, branch, seq, message, author, timestamp_ms, git_sha, git_parent_sha, manifest_oid, format_version, kind FROM nodes WHERE node_id=?`, nodeID)
	n, err := scanNode(row)
	if err == sql.ErrNoRows {
		return NodeMeta{}, nil
	}
	return n, err
}

// Ref returns the node id a named ref points at.
func (db *DB) Ref(name string) (string, error) {
	var nodeID string
	err := db.sql.QueryRow(`SELECT node_id FROM refs WHERE name=?`, name).Scan(&nodeID)
	if err != nil {
		if err == sql.ErrNoRows {
			return "", nil
		}
		return "", err
	}
	return nodeID, nil
}

// ObjectCount returns how many distinct objects are indexed locally.
func (db *DB) ObjectCount() (int, error) {
	var n int
	err := db.sql.QueryRow(`SELECT COUNT(*) FROM objects`).Scan(&n)
	return n, err
}

// NodeCount returns how many nodes are indexed locally.
func (db *DB) NodeCount() (int, error) {
	var n int
	err := db.sql.QueryRow(`SELECT COUNT(*) FROM nodes`).Scan(&n)
	return n, err
}
