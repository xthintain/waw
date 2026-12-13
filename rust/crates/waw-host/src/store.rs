//! Storage port for the local host: JSONL session bodies plus the
//! `meta.sqlite` metadata cache.
//!
//! This is a **declaration only** (TASKS T009 / AUDIT RT-15). The skeleton has
//! no filesystem or SQLite implementation; a later phase fills it in without
//! changing the shape frozen here:
//!
//! - conversation bodies stay append-only JSONL under
//!   `<configDir>/sessions/<id>.jsonl`; they are never copied into SQLite;
//! - `meta.sqlite` holds the six tables from `tui/src/local/meta-db.ts`:
//!   `projects`, `sessions`, `ssh_profile`, `ssh_hosts`, `app_state`,
//!   `session_workspace`.
//!
//! Timestamps are Unix milliseconds (`INTEGER` in SQLite), matching Node's
//! `Date.now()`. Booleans are stored as `0`/`1`. `parallel_json` is opaque text
//! so a corrupt cache row falls back to the JSONL header exactly as Node does.

use std::fmt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Project every session belongs to unless the user changes it.
pub const DEFAULT_PROJECT_ID: &str = "default";

/// Exact `CREATE TABLE`/index statements from `openMetaDb` in `meta-db.ts`.
///
/// Frozen intentionally: a later Rust store must open the same file Node wrote,
/// and a column rename here would silently orphan conversations.
pub const META_SQLITE_SCHEMA: &str = r#"
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'local',
  location TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  workspace_root TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  avg_tok_per_sec REAL,
  kind TEXT,
  parent_id TEXT,
  parallel_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
CREATE TABLE IF NOT EXISTS ssh_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  profile_json TEXT NOT NULL DEFAULT '{}',
  passphrase TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ssh_hosts (
  alias TEXT PRIMARY KEY,
  host_name TEXT,
  user_name TEXT,
  port INTEGER,
  identity_file TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL DEFAULT 0,
  last_ok_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_ssh_hosts_verified ON ssh_hosts(verified DESC, last_seen_at DESC);
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS session_workspace (
  session_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  root TEXT NOT NULL,
  ssh_host TEXT,
  updated_at INTEGER NOT NULL
);
"#;

/// `<configDir>/meta.sqlite`.
pub fn meta_db_path(config_dir: &Path) -> PathBuf {
    config_dir.join("meta.sqlite")
}

/// `<configDir>/sessions`.
pub fn sessions_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("sessions")
}

/// `<configDir>/sessions/<id>.jsonl`.
///
/// Callers must validate `session_id` with [`is_safe_session_id`] before
/// joining: this helper deliberately does not rewrite an id into a path.
pub fn session_jsonl_path(config_dir: &Path, session_id: &str) -> PathBuf {
    sessions_dir(config_dir).join(format!("{session_id}.jsonl"))
}

/// A session id that cannot escape the sessions directory.
pub fn is_safe_session_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Failure reported by a [`HostStore`] implementation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    Io(String),
    Db(String),
    Invalid(String),
    Unsupported(&'static str),
}

impl fmt::Display for StoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(detail) => write!(formatter, "io error: {detail}"),
            Self::Db(detail) => write!(formatter, "meta.sqlite error: {detail}"),
            Self::Invalid(detail) => write!(formatter, "invalid store input: {detail}"),
            Self::Unsupported(operation) => write!(formatter, "unsupported: {operation}"),
        }
    }
}

impl std::error::Error for StoreError {}

/// `projects` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MetaProject {
    pub id: String,
    pub name: String,
    /// Free-form TEXT in SQLite; known values are `local`, `remote`, `tree`.
    pub kind: String,
    pub location: String,
    pub pinned: bool,
    pub archived: bool,
    pub created_at: i64,
}

/// `sessions` row (metadata only — messages stay in JSONL).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaSession {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub workspace_root: String,
    pub pinned: bool,
    pub archived: bool,
    /// Last finished run's generation speed; `None` when never measured.
    pub avg_tok_per_sec: Option<f64>,
    /// `main` / `parallel` for child sessions; `None` for ordinary rows.
    pub kind: Option<String>,
    pub parent_id: Option<String>,
    /// Opaque `ParallelTask` JSON, preserved byte-for-byte.
    pub parallel_json: Option<String>,
}

/// `ssh_profile` row (`id` is always 1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshProfile {
    pub profile_json: String,
    pub passphrase: String,
    pub updated_at: i64,
}

/// `ssh_hosts` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SshHost {
    pub alias: String,
    pub host_name: Option<String>,
    pub user_name: Option<String>,
    pub port: Option<i64>,
    pub identity_file: Option<String>,
    pub verified: bool,
    pub last_seen_at: i64,
    pub last_ok_at: Option<i64>,
}

/// Whether a `session_workspace.root` is local or on an SSH host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceKind {
    Local,
    Remote,
}

impl WorkspaceKind {
    /// SQLite spelling.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Remote => "remote",
        }
    }
}

/// `session_workspace` row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionWorkspace {
    pub session_id: String,
    pub kind: WorkspaceKind,
    pub root: String,
    pub ssh_host: Option<String>,
    pub updated_at: i64,
}

/// The storage port a real host will implement.
///
/// Methods are synchronous because both backends are local: `std::fs` append
/// and `rusqlite` are blocking, and a caller on the async path can offload the
/// whole store. The trait is object safe (`Arc<dyn HostStore>`).
///
/// Write paths are expected to be atomic where the format allows it (JSONL
/// append with one `write_all` per line, SQLite transactions), and callers are
/// expected to serialize writers per session — the host is the single writer.
pub trait HostStore: Send + Sync {
    // ---- JSONL session bodies ------------------------------------------
    /// Append one already-serialized JSON line (no trailing newline required).
    fn append_session_line(&self, session_id: &str, line: &str) -> Result<(), StoreError>;
    /// Whole session body, or `None` when the file does not exist.
    fn read_session(&self, session_id: &str) -> Result<Option<Vec<u8>>, StoreError>;
    /// Every stored session id (file stems), unordered.
    fn list_session_ids(&self) -> Result<Vec<String>, StoreError>;
    /// Remove the JSONL body; a missing file is not an error.
    fn delete_session(&self, session_id: &str) -> Result<(), StoreError>;

    // ---- meta.sqlite: projects ----------------------------------------
    fn list_projects(&self) -> Result<Vec<MetaProject>, StoreError>;
    fn upsert_project(&self, project: &MetaProject) -> Result<(), StoreError>;
    /// Refuses to delete [`DEFAULT_PROJECT_ID`], like Node.
    fn delete_project(&self, id: &str) -> Result<(), StoreError>;

    // ---- meta.sqlite: sessions ----------------------------------------
    fn list_sessions(&self) -> Result<Vec<MetaSession>, StoreError>;
    fn get_session(&self, id: &str) -> Result<Option<MetaSession>, StoreError>;
    fn upsert_session(&self, session: &MetaSession) -> Result<(), StoreError>;
    fn delete_session_meta(&self, id: &str) -> Result<(), StoreError>;

    // ---- meta.sqlite: ssh ---------------------------------------------
    fn get_ssh_profile(&self) -> Result<Option<SshProfile>, StoreError>;
    fn put_ssh_profile(&self, profile: &SshProfile) -> Result<(), StoreError>;
    fn list_ssh_hosts(&self) -> Result<Vec<SshHost>, StoreError>;
    fn upsert_ssh_host(&self, host: &SshHost) -> Result<(), StoreError>;
    /// Mark a host verified and refresh `last_seen_at` / `last_ok_at`.
    fn mark_ssh_host_verified(&self, alias: &str, at_ms: i64) -> Result<(), StoreError>;

    // ---- meta.sqlite: app_state ---------------------------------------
    fn get_app_state(&self, key: &str) -> Result<Option<String>, StoreError>;
    fn put_app_state(&self, key: &str, value: &str, updated_at_ms: i64) -> Result<(), StoreError>;
    fn delete_app_state(&self, key: &str) -> Result<(), StoreError>;

    // ---- meta.sqlite: session_workspace -------------------------------
    fn list_session_workspaces(&self) -> Result<Vec<SessionWorkspace>, StoreError>;
    fn put_session_workspace(&self, row: &SessionWorkspace) -> Result<(), StoreError>;
    fn delete_session_workspace(&self, session_id: &str) -> Result<(), StoreError>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_freezes_all_six_tables() {
        for table in [
            "projects",
            "sessions",
            "ssh_profile",
            "ssh_hosts",
            "app_state",
            "session_workspace",
        ] {
            assert!(
                META_SQLITE_SCHEMA.contains(&format!("CREATE TABLE IF NOT EXISTS {table} (")),
                "missing table {table}"
            );
        }
        assert!(META_SQLITE_SCHEMA.contains("idx_sessions_updated"));
        assert!(META_SQLITE_SCHEMA.contains("idx_ssh_hosts_verified"));
        assert!(META_SQLITE_SCHEMA.contains("parallel_json TEXT"));
        assert!(META_SQLITE_SCHEMA.contains("avg_tok_per_sec REAL"));
    }

    #[test]
    fn paths_live_under_the_config_dir() {
        let root = Path::new("/tmp/waw-config");
        assert_eq!(
            meta_db_path(root),
            PathBuf::from("/tmp/waw-config/meta.sqlite")
        );
        assert_eq!(
            session_jsonl_path(root, "s0123456789"),
            PathBuf::from("/tmp/waw-config/sessions/s0123456789.jsonl")
        );
    }

    #[test]
    fn session_ids_cannot_escape_the_sessions_directory() {
        assert!(is_safe_session_id("s0123456789"));
        assert!(is_safe_session_id("2d268cbe-4cfb-40c8-ba31-f1011253bb29"));
        assert!(!is_safe_session_id(""));
        assert!(!is_safe_session_id("../meta"));
        assert!(!is_safe_session_id("a/b"));
        assert!(!is_safe_session_id("a b"));
    }

    #[test]
    fn the_port_stays_object_safe() {
        fn assert_object_safe(_: &dyn HostStore) {}
        let _ = assert_object_safe;
    }
}
