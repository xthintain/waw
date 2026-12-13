//! Plugin activation queue and usage counters.
//!
//! File-compatible with `data/plugin-slots.json` as written by
//! `PluginSlotStore` in the Node hub:
//!
//! ```json
//! { "queue": ["id"], "usage": { "id": 3 }, "updatedAt": "..." }
//! ```
//!
//! Loading is lenient like `normalizeState`: non-string queue entries are
//! dropped, usage values are coerced with `Number(value) || 0` semantics, and
//! a missing `updatedAt` is stamped from the injected clock. Saving always
//! stamps a fresh `updatedAt`, matching `save`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use indexmap::IndexMap;
use serde::Serialize;
use serde_json::Value;

use crate::atomic_file::write_atomic;
use crate::clock::Clock;
use crate::error::PluginError;

/// Activation queue plus cumulative tool-use counters.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginSlotState {
    /// Activated ids, first activated first.
    pub queue: Vec<String>,
    /// Tool-call counters by plugin id.
    pub usage: IndexMap<String, i64>,
    pub updated_at: String,
}

/// Empty state stamped with `clock`.
pub fn empty_slot_state(clock: &dyn Clock) -> PluginSlotState {
    PluginSlotState {
        queue: Vec::new(),
        usage: IndexMap::new(),
        updated_at: clock.now_iso8601(),
    }
}

/// Normalize a parsed state file exactly like `normalizeState`.
pub fn normalize_slot_state(raw: Option<&Value>, clock: &dyn Clock) -> PluginSlotState {
    let Some(Value::Object(object)) = raw else {
        return empty_slot_state(clock);
    };
    let queue = object
        .get("queue")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let usage = object
        .get("usage")
        .and_then(Value::as_object)
        .map(|entries| {
            entries
                .iter()
                .map(|(id, value)| (id.clone(), coerce_usage(value)))
                .collect()
        })
        .unwrap_or_default();
    let updated_at = object
        .get("updatedAt")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| clock.now_iso8601());
    PluginSlotState {
        queue,
        usage,
        updated_at,
    }
}

/// `Number(value) || 0`, truncated to the integer counters the hub produces.
fn coerce_usage(value: &Value) -> i64 {
    let number = match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().parse::<f64>().ok(),
        Value::Bool(true) => Some(1.0),
        Value::Bool(false) | Value::Null => Some(0.0),
        _ => None,
    };
    number
        .filter(|number| number.is_finite())
        .map(|number| number.trunc() as i64)
        .unwrap_or(0)
}

/// File-backed slot state.
pub struct PluginSlotStore {
    path: PathBuf,
    state: PluginSlotState,
    clock: Arc<dyn Clock>,
}

impl PluginSlotStore {
    /// Open the store at `path`, loading the current state.
    pub fn open(path: impl Into<PathBuf>, clock: Arc<dyn Clock>) -> Self {
        let path = path.into();
        let state = load_file(&path, clock.as_ref());
        Self { path, state, clock }
    }

    /// The backing file path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Current state (loaded at open or written by the last [`save`]).
    pub fn load(&self) -> PluginSlotState {
        self.state.clone()
    }

    /// Persist `state` with a fresh `updatedAt` and return the stored value.
    pub fn save(&mut self, state: PluginSlotState) -> Result<PluginSlotState, PluginError> {
        let next = PluginSlotState {
            queue: state.queue,
            usage: state.usage,
            updated_at: self.clock.now_iso8601(),
        };
        let body = serde_json::to_string_pretty(&next).map_err(|error| PluginError::Store {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })?;
        write_atomic(&self.path, &format!("{body}\n")).map_err(|error| PluginError::Store {
            path: self.path.display().to_string(),
            message: error.to_string(),
        })?;
        self.state = next.clone();
        Ok(next)
    }
}

fn load_file(path: &Path, clock: &dyn Clock) -> PluginSlotState {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return empty_slot_state(clock);
    };
    let parsed = serde_json::from_str::<Value>(&raw).ok();
    normalize_slot_state(parsed.as_ref(), clock)
}

/// Startup selection: every installed plugin, ordered by usage, previous
/// queue position, then id.
///
/// The Node original uses `localeCompare` for the final tie-break. Ids are
/// CUIDs/UUIDs/`env:` names (ASCII), so byte order and `localeCompare` agree;
/// this is the one deliberate simplification.
pub fn select_default_loaded_ids(
    installed_ids: &[String],
    usage: &IndexMap<String, i64>,
    previous_queue: &[String],
) -> Vec<String> {
    let previous: HashMap<&str, usize> = previous_queue
        .iter()
        .enumerate()
        .map(|(index, id)| (id.as_str(), index))
        .collect();
    let mut selected = installed_ids.to_vec();
    selected.sort_by(|a, b| {
        let usage_a = usage.get(a).copied().unwrap_or(0);
        let usage_b = usage.get(b).copied().unwrap_or(0);
        if usage_a != usage_b {
            return usage_b.cmp(&usage_a);
        }
        let index_a = previous.get(a.as_str()).copied().unwrap_or(usize::MAX);
        let index_b = previous.get(b.as_str()).copied().unwrap_or(usize::MAX);
        if index_a != index_b {
            return index_a.cmp(&index_b);
        }
        a.cmp(b)
    });
    selected
}

/// Increment one plugin's counter.
pub fn bump_usage(usage: &mut IndexMap<String, i64>, plugin_id: &str) -> i64 {
    let next = usage.get(plugin_id).copied().unwrap_or(0) + 1;
    usage.insert(plugin_id.to_string(), next);
    next
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::SystemClock;
    use serde_json::json;
    use tempfile::tempdir;

    struct FixedClock(&'static str);

    impl Clock for FixedClock {
        fn now_iso8601(&self) -> String {
            self.0.to_string()
        }

        fn now_millis(&self) -> i64 {
            0
        }
    }

    #[test]
    fn normalization_matches_node_leniency() {
        let clock = FixedClock("2026-01-01T00:00:00.000Z");
        let raw = json!({
            "queue": [1, "a", null, "b"],
            "usage": {"a": "3", "b": 2.9, "c": "oops", "d": true}
        });
        let state = normalize_slot_state(Some(&raw), &clock);
        assert_eq!(state.queue, ["a", "b"]);
        assert_eq!(state.usage["a"], 3);
        assert_eq!(state.usage["b"], 2);
        assert_eq!(state.usage["c"], 0);
        assert_eq!(state.usage["d"], 1);
        assert_eq!(state.updated_at, "2026-01-01T00:00:00.000Z");
    }

    #[test]
    fn garbage_files_load_empty() {
        let dir = tempdir().unwrap();
        let clock = Arc::new(SystemClock);
        let path = dir.path().join("plugin-slots.json");
        std::fs::write(&path, "[]").unwrap();
        let store = PluginSlotStore::open(&path, clock.clone());
        assert!(store.load().queue.is_empty());
        assert!(store.load().usage.is_empty());

        let missing = PluginSlotStore::open(dir.path().join("missing.json"), clock);
        assert!(missing.load().queue.is_empty());
    }

    #[test]
    fn save_stamps_updated_at_and_round_trips() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("nested/plugin-slots.json");
        let mut store = PluginSlotStore::open(&path, Arc::new(FixedClock("t1")));
        let mut state = store.load();
        state.queue.push("a".into());
        bump_usage(&mut state.usage, "a");
        let saved = store.save(state).unwrap();
        assert_eq!(saved.updated_at, "t1");

        let mut reopened = PluginSlotStore::open(&path, Arc::new(FixedClock("t2")));
        assert_eq!(reopened.load().queue, ["a"]);
        assert_eq!(reopened.load().usage["a"], 1);
        assert_eq!(reopened.load().updated_at, "t1");

        let mut state = reopened.load();
        state.queue.clear();
        let saved = reopened.save(state).unwrap();
        assert_eq!(saved.updated_at, "t2");
    }

    #[test]
    fn default_loaded_ids_order_by_usage_then_queue_then_id() {
        let mut usage = IndexMap::new();
        usage.insert("a".into(), 1);
        usage.insert("b".into(), 1);
        usage.insert("c".into(), 5);
        let selected =
            select_default_loaded_ids(&["a".into(), "b".into(), "c".into()], &usage, &["b".into()]);
        assert_eq!(selected, ["c", "b", "a"]);
    }

    #[test]
    fn bump_usage_counts_from_zero() {
        let mut usage = IndexMap::new();
        assert_eq!(bump_usage(&mut usage, "x"), 1);
        assert_eq!(bump_usage(&mut usage, "x"), 2);
    }
}
