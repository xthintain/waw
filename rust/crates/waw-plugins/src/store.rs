//! Install-record store.
//!
//! File-compatible with `data/plugin-hub.json` as written by
//! `PluginHubStore` in the Node hub:
//!
//! ```json
//! { "entries": [ { "id": "...", "kind": "mcp", "name": "...", ... } ] }
//! ```
//!
//! A missing or unreadable file means "no entries" (the Node `loadFile`
//! behaviour). Individual rows that do not deserialize are skipped instead of
//! discarding every other installed plugin; the Node hub would keep them as
//! untyped objects, which Rust cannot represent safely. Unknown **config**
//! fields are not lost: `config` stays [`serde_json::Value`].

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::atomic_file::write_atomic;
use crate::error::PluginError;
use crate::types::InstallRecord;

#[derive(Serialize)]
struct StoreFile<'a> {
    entries: &'a [InstallRecord],
}

/// In-memory install records backed by one JSON file.
#[derive(Debug)]
pub struct PluginHubStore {
    path: PathBuf,
    entries: Vec<InstallRecord>,
}

impl PluginHubStore {
    /// Open the store at `path`, loading whatever is already there.
    pub fn open(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let entries = load_entries(&path);
        Self { path, entries }
    }

    /// The backing file path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Installed records in insertion order (Node `orderBy installedAt asc`).
    pub fn entries(&self) -> &[InstallRecord] {
        &self.entries
    }

    /// A detached copy of every record.
    pub fn load(&self) -> Vec<InstallRecord> {
        self.entries.clone()
    }

    /// Find one record by id.
    pub fn find_by_id(&self, id: &str) -> Option<&InstallRecord> {
        self.entries.iter().find(|entry| entry.id == id)
    }

    /// Find one record by name.
    pub fn find_by_name(&self, name: &str) -> Option<&InstallRecord> {
        self.entries.iter().find(|entry| entry.name == name)
    }

    /// Replace a record in place or append it, then persist.
    pub fn upsert(&mut self, entry: InstallRecord) -> Result<(), PluginError> {
        match self
            .entries
            .iter_mut()
            .find(|existing| existing.id == entry.id)
        {
            Some(existing) => *existing = entry,
            None => self.entries.push(entry),
        }
        self.persist()
    }

    /// Remove a record by id. Returns whether it existed; only a removal
    /// writes the file, matching the Node `remove`.
    pub fn remove(&mut self, id: &str) -> Result<bool, PluginError> {
        let before = self.entries.len();
        self.entries.retain(|entry| entry.id != id);
        if self.entries.len() == before {
            return Ok(false);
        }
        self.persist()?;
        Ok(true)
    }

    fn persist(&self) -> Result<(), PluginError> {
        let body = serde_json::to_string_pretty(&StoreFile {
            entries: &self.entries,
        })
        .map_err(|error| PluginError::Store {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })?;
        write_atomic(&self.path, &format!("{body}\n")).map_err(|error| PluginError::Store {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })
    }
}

fn load_entries(path: &Path) -> Vec<InstallRecord> {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return Vec::new();
    };
    let Some(rows) = parsed.get("entries").and_then(Value::as_array) else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| serde_json::from_value::<InstallRecord>(row.clone()).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::tempdir;

    fn record(id: &str, name: &str, config: Value) -> InstallRecord {
        InstallRecord {
            id: id.into(),
            kind: crate::types::PluginKind::Mcp,
            name: name.into(),
            description: None,
            config,
            installed_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        }
    }

    #[test]
    fn missing_and_corrupt_files_read_as_empty() {
        let dir = tempdir().unwrap();
        let missing = PluginHubStore::open(dir.path().join("nope.json"));
        assert!(missing.entries().is_empty());

        let corrupt = dir.path().join("corrupt.json");
        std::fs::write(&corrupt, "{not json").unwrap();
        assert!(PluginHubStore::open(&corrupt).entries().is_empty());

        let wrong_shape = dir.path().join("shape.json");
        std::fs::write(&wrong_shape, r#"{"entries":"nope"}"#).unwrap();
        assert!(PluginHubStore::open(&wrong_shape).entries().is_empty());
    }

    #[test]
    fn legacy_file_is_read_with_unknown_config_fields_intact() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("plugin-hub.json");
        std::fs::write(
            &path,
            format!(
                "{{\"entries\":{}}}",
                serde_json::to_string(&json!([{
                    "id": "a",
                    "kind": "mcp",
                    "name": "A",
                    "config": {"command": "node", "futureField": {"x": 1}},
                    "installedAt": "2026-01-01T00:00:00.000Z",
                    "updatedAt": "2026-01-01T00:00:00.000Z"
                }]))
                .unwrap()
            ),
        )
        .unwrap();
        let store = PluginHubStore::open(&path);
        let entry = store.find_by_id("a").unwrap();
        assert_eq!(entry.config["futureField"]["x"], 1);
        assert_eq!(store.find_by_name("A").unwrap().id, "a");
    }

    #[test]
    fn upsert_preserves_order_and_writes_the_node_shape() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("data/plugin-hub.json");
        let mut store = PluginHubStore::open(&path);
        store
            .upsert(record("a", "A", json!({"command": "node"})))
            .unwrap();
        store
            .upsert(record("b", "B", json!({"command": "node"})))
            .unwrap();
        store
            .upsert(record("a", "A2", json!({"command": "node2"})))
            .unwrap();

        let reopened = PluginHubStore::open(&path);
        let ids: Vec<_> = reopened.entries().iter().map(|e| e.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
        assert_eq!(reopened.find_by_id("a").unwrap().name, "A2");

        let raw: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert!(raw["entries"].is_array());
        assert_eq!(raw["entries"][1]["id"], "b");
        assert!(raw["entries"][1].get("description").is_none());
    }

    #[test]
    fn remove_is_idempotent_and_only_writes_on_change() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("plugin-hub.json");
        let mut store = PluginHubStore::open(&path);
        store
            .upsert(record("a", "A", json!({"command": "node"})))
            .unwrap();
        assert!(store.remove("a").unwrap());
        assert!(!store.remove("a").unwrap());
        assert!(PluginHubStore::open(&path).entries().is_empty());
    }

    #[test]
    fn malformed_rows_are_skipped_without_dropping_their_neighbours() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("plugin-hub.json");
        std::fs::write(
            &path,
            r#"{"entries":[{"id":"a","kind":"mcp","name":"A","config":{},"installedAt":"x","updatedAt":"y"},{"broken":true}]}"#,
        )
        .unwrap();
        let store = PluginHubStore::open(&path);
        assert_eq!(store.entries().len(), 1);
        assert_eq!(store.entries()[0].id, "a");
    }
}
