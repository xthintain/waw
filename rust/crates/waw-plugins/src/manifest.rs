//! Plugin manifest reader.
//!
//! Mirrors `services/agent-service/src/business/plugin-hub/plugin-hub-manifest.ts`:
//! candidates are tried in order (`.claude-plugin/plugin.json`, `plugin.json`,
//! `plugins.json`), only `name` and `description` are read, and the first
//! **existing** candidate decides the answer. A candidate that exists but is
//! not valid JSON returns `None` — the reader does not fall through to the next
//! file, which is the Node behaviour and matters for classify/install parity.

use std::path::{Path, PathBuf};

use serde_json::Value;

/// Manifest locations, in lookup order.
pub const MANIFEST_CANDIDATES: [&str; 3] =
    [".claude-plugin/plugin.json", "plugin.json", "plugins.json"];

/// The summary the hub stores for an installed plugin book.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PluginManifest {
    pub name: Option<String>,
    pub description: Option<String>,
}

/// Read the manifest of `dir`, if one exists.
///
/// Returns `None` when no candidate exists or the chosen file cannot be read
/// or parsed. Fields with non-string values are treated as absent, matching
/// the Node `typeof d.name === 'string'` checks.
pub fn read_plugin_manifest(dir: impl AsRef<Path>) -> Option<PluginManifest> {
    let dir = dir.as_ref();
    for candidate in MANIFEST_CANDIDATES {
        let path = dir.join(candidate);
        if !path.exists() {
            continue;
        }
        return parse_manifest(&path);
    }
    None
}

/// Its a plugin manifest candidate: `read_plugin_manifest(dir).is_some()`.
pub fn has_plugin_manifest(dir: impl AsRef<Path>) -> bool {
    read_plugin_manifest(dir).is_some()
}

fn parse_manifest(path: &Path) -> Option<PluginManifest> {
    let raw = std::fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let object = value.as_object();
    Some(PluginManifest {
        name: object
            .and_then(|map| map.get("name"))
            .and_then(Value::as_str)
            .map(str::to_string),
        description: object
            .and_then(|map| map.get("description"))
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}

/// The manifest candidates as paths below `dir`.
pub fn manifest_paths(dir: impl AsRef<Path>) -> Vec<PathBuf> {
    let dir = dir.as_ref();
    MANIFEST_CANDIDATES
        .iter()
        .map(|candidate| dir.join(candidate))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn write(path: &Path, body: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, body).unwrap();
    }

    #[test]
    fn claude_plugin_directory_wins_over_flat_candidates() {
        let dir = tempdir().unwrap();
        write(
            &dir.path().join(".claude-plugin/plugin.json"),
            r#"{"name":"nested","description":"from nested"}"#,
        );
        write(
            &dir.path().join("plugin.json"),
            r#"{"name":"flat","description":"from flat"}"#,
        );
        let manifest = read_plugin_manifest(dir.path()).unwrap();
        assert_eq!(manifest.name.as_deref(), Some("nested"));
        assert_eq!(manifest.description.as_deref(), Some("from nested"));
    }

    #[test]
    fn flat_plugin_json_is_used_when_nested_is_absent() {
        let dir = tempdir().unwrap();
        write(&dir.path().join("plugin.json"), r#"{"name":"flat"}"#);
        assert_eq!(
            read_plugin_manifest(dir.path()).unwrap().name.as_deref(),
            Some("flat")
        );
    }

    #[test]
    fn plugins_json_is_the_last_candidate() {
        let dir = tempdir().unwrap();
        write(
            &dir.path().join("plugins.json"),
            r#"{"description":"book"}"#,
        );
        let manifest = read_plugin_manifest(dir.path()).unwrap();
        assert_eq!(manifest.name, None);
        assert_eq!(manifest.description.as_deref(), Some("book"));
    }

    #[test]
    fn invalid_json_stops_the_search_instead_of_falling_through() {
        let dir = tempdir().unwrap();
        write(&dir.path().join("plugin.json"), "{not json");
        write(&dir.path().join("plugins.json"), r#"{"name":"fallback"}"#);
        assert_eq!(read_plugin_manifest(dir.path()), None);
        assert!(!has_plugin_manifest(dir.path()));
    }

    #[test]
    fn non_string_fields_are_absent() {
        let dir = tempdir().unwrap();
        write(
            &dir.path().join("plugin.json"),
            r#"{"name": 42, "description": ["x"]}"#,
        );
        let manifest = read_plugin_manifest(dir.path()).unwrap();
        assert_eq!(manifest, PluginManifest::default());
    }

    #[test]
    fn valid_json_that_is_not_an_object_yields_empty_fields() {
        let dir = tempdir().unwrap();
        write(&dir.path().join("plugin.json"), "[]");
        assert_eq!(
            read_plugin_manifest(dir.path()),
            Some(PluginManifest::default())
        );
    }

    #[test]
    fn missing_directory_yields_none() {
        let dir = tempdir().unwrap();
        assert_eq!(read_plugin_manifest(dir.path().join("nope")), None);
    }
}
