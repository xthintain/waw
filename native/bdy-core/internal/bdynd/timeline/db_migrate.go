package timeline

import (
	"database/sql"
	"fmt"
)

const timelineSchemaVersion = 3

func (db *DB) migrate() error {
	version, err := db.schemaVersion()
	if err != nil {
		return err
	}
	if version < 1 {
		if err := db.migrateV1(); err != nil {
			return err
		}
		version = 1
	}
	// Version 1 databases may predate git columns because schema was frozen
	// after the first successful open. Re-apply those ALTERs every time.
	if err := db.ensureNodeGitColumns(); err != nil {
		return err
	}
	if err := db.ensureNodeKindColumn(); err != nil {
		return err
	}
	// Merge edges live in their own table so every existing node SELECT keeps
	// its column list; only list/branch-index paths join them in.
	if err := db.ensureNodeMergesTable(); err != nil {
		return err
	}
	if version < 2 {
		if err := db.migrateV2(); err != nil {
			return err
		}
		version = 2
	}
	if version < 3 {
		if err := db.migrateV3(); err != nil {
			return err
		}
		version = 3
	}
	return db.writeSchemaVersion(version)
}

func (db *DB) schemaVersion() (int, error) {
	var version int
	err := db.sql.QueryRow(`SELECT version FROM timeline_schema LIMIT 1`).Scan(&version)
	if err == sql.ErrNoRows || (err != nil && contains(err.Error(), "no such table")) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("read timeline schema version: %w", err)
	}
	return version, nil
}

func (db *DB) writeSchemaVersion(version int) error {
	if _, err := db.sql.Exec(`CREATE TABLE IF NOT EXISTS timeline_schema (version INTEGER NOT NULL)`); err != nil {
		return fmt.Errorf("create timeline schema version: %w", err)
	}
	if _, err := db.sql.Exec(`DELETE FROM timeline_schema`); err != nil {
		return fmt.Errorf("clear timeline schema version: %w", err)
	}
	if _, err := db.sql.Exec(`INSERT INTO timeline_schema (version) VALUES (?)`, version); err != nil {
		return fmt.Errorf("write timeline schema version: %w", err)
	}
	return nil
}

func (db *DB) migrateV1() error {
	tableStatements := []string{
		`CREATE TABLE IF NOT EXISTS blocks (
			id TEXT PRIMARY KEY,
			kind TEXT NOT NULL,
			state TEXT NOT NULL,
			size INTEGER NOT NULL DEFAULT 0,
			sha256 TEXT NOT NULL DEFAULT '',
			remote_path TEXT NOT NULL DEFAULT '',
			created_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS nodes (
			node_id TEXT PRIMARY KEY,
			parent_id TEXT NOT NULL DEFAULT '',
			branch TEXT NOT NULL DEFAULT '',
			seq INTEGER NOT NULL DEFAULT 0,
			block_id TEXT NOT NULL DEFAULT '',
			message TEXT NOT NULL DEFAULT '',
			author TEXT NOT NULL DEFAULT '',
			timestamp_ms INTEGER NOT NULL DEFAULT 0,
			git_sha TEXT NOT NULL DEFAULT '',
			git_parent_sha TEXT NOT NULL DEFAULT '',
			manifest_oid TEXT NOT NULL DEFAULT '',
			format_version INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS refs (
			name TEXT PRIMARY KEY,
			node_id TEXT NOT NULL DEFAULT '',
			updated_at INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS objects (
			oid TEXT PRIMARY KEY,
			size INTEGER NOT NULL DEFAULT 0,
			sha256 TEXT NOT NULL DEFAULT '',
			block_id TEXT NOT NULL DEFAULT '',
			ref_count INTEGER NOT NULL DEFAULT 0
		)`,
	}
	for _, stmt := range tableStatements {
		if _, err := db.sql.Exec(stmt); err != nil {
			return fmt.Errorf("migrate tables: %w", err)
		}
	}
	for _, stmt := range []string{
		`CREATE INDEX IF NOT EXISTS idx_nodes_branch_seq ON nodes(branch, seq)`,
		`CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id)`,
		`CREATE INDEX IF NOT EXISTS idx_blocks_state ON blocks(state)`,
		`CREATE INDEX IF NOT EXISTS idx_objects_block ON objects(block_id)`,
	} {
		if _, err := db.sql.Exec(stmt); err != nil {
			return fmt.Errorf("migrate indexes: %w", err)
		}
	}
	return nil
}

func (db *DB) ensureNodeGitColumns() error {
	for _, column := range []string{
		"git_sha TEXT NOT NULL DEFAULT ''",
		"git_parent_sha TEXT NOT NULL DEFAULT ''",
		"manifest_oid TEXT NOT NULL DEFAULT ''",
		"format_version INTEGER NOT NULL DEFAULT 0",
	} {
		if _, err := db.sql.Exec("ALTER TABLE nodes ADD COLUMN " + column); err != nil && !isDuplicateColumn(err) {
			return fmt.Errorf("migrate node metadata: %w", err)
		}
	}
	if _, err := db.sql.Exec(`CREATE INDEX IF NOT EXISTS idx_nodes_git_sha ON nodes(git_sha)`); err != nil {
		return fmt.Errorf("migrate git sha index: %w", err)
	}
	return nil
}

func (db *DB) ensureNodeKindColumn() error {
	if _, err := db.sql.Exec(`ALTER TABLE nodes ADD COLUMN kind TEXT NOT NULL DEFAULT ''`); err != nil && !isDuplicateColumn(err) {
		return fmt.Errorf("migrate node kind: %w", err)
	}
	return nil
}

func (db *DB) ensureNodeMergesTable() error {
	if _, err := db.sql.Exec(
		`CREATE TABLE IF NOT EXISTS node_merges (
			node_id TEXT PRIMARY KEY,
			sources TEXT NOT NULL DEFAULT '[]'
		)`); err != nil {
		return fmt.Errorf("migrate node merges: %w", err)
	}
	return nil
}

func (db *DB) migrateV2() error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS sync_meta (
			id INTEGER PRIMARY KEY CHECK (id = 1),
			reason TEXT NOT NULL DEFAULT '',
			message TEXT NOT NULL DEFAULT '',
			since_ms INTEGER NOT NULL DEFAULT 0,
			remote_root TEXT NOT NULL DEFAULT ''
		)`,
		`INSERT OR IGNORE INTO sync_meta (id) VALUES (1)`,
		`CREATE TABLE IF NOT EXISTS sync_pending (
			commit_id TEXT PRIMARY KEY,
			block_id TEXT NOT NULL DEFAULT '',
			branch TEXT NOT NULL DEFAULT '',
			object_ids_json TEXT NOT NULL DEFAULT '[]',
			request_id TEXT NOT NULL DEFAULT '',
			attempts INTEGER NOT NULL DEFAULT 0,
			last_error TEXT NOT NULL DEFAULT '',
			diagnostic_json TEXT NOT NULL DEFAULT '',
			next_retry_ms INTEGER NOT NULL DEFAULT 0,
			uploads_json TEXT NOT NULL DEFAULT '{}',
			queued_at_ms INTEGER NOT NULL DEFAULT 0
		)`,
		`CREATE TABLE IF NOT EXISTS sync_audit (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			commit_id TEXT NOT NULL,
			time_ms INTEGER NOT NULL,
			version INTEGER NOT NULL DEFAULT 1,
			block_id TEXT NOT NULL DEFAULT '',
			object_id TEXT NOT NULL DEFAULT '',
			stage TEXT NOT NULL,
			outcome TEXT NOT NULL,
			attempt INTEGER NOT NULL DEFAULT 0,
			has_upload_id INTEGER,
			diagnostic_json TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS idx_sync_audit_commit_time ON sync_audit(commit_id, time_ms, id)`,
		`CREATE INDEX IF NOT EXISTS idx_sync_pending_queued ON sync_pending(queued_at_ms, commit_id)`,
	}
	for _, stmt := range statements {
		if _, err := db.sql.Exec(stmt); err != nil {
			return fmt.Errorf("migrate sync tables: %w", err)
		}
	}
	return nil
}

func (db *DB) migrateV3() error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS remote_synced_objects (
			remote_root TEXT NOT NULL,
			oid TEXT NOT NULL,
			synced_at_ms INTEGER NOT NULL,
			PRIMARY KEY (remote_root, oid)
		)`,
	}
	for _, stmt := range statements {
		if _, err := db.sql.Exec(stmt); err != nil {
			return fmt.Errorf("migrate remote synced objects table: %w", err)
		}
	}
	return nil
}

func isDuplicateColumn(err error) bool {
	return err != nil && (contains(err.Error(), "duplicate column name") || contains(err.Error(), "already exists"))
}

func contains(value, needle string) bool {
	for i := 0; i+len(needle) <= len(value); i++ {
		if value[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}
