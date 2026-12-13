//! `GET /tools` rows.
//!
//! Node answers `{ tools: feed.toolInventory() }`, where each row comes from
//! `tui/src/input/toolIndex.ts` (`ToolEntry`): `kind`, `name`, `desc`, `state`,
//! and optional `usage` / `usageDefault` / `overridden` / `source`. The
//! skeleton has no kernel registry yet, so it serves whatever a
//! [`ToolInventory`] supplies — empty by default.

use serde::{Deserialize, Serialize};

/// Which group a row belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolKind {
    Tool,
    Mcp,
    Skill,
}

/// One-glance readiness pill.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolState {
    Loaded,
    Idle,
    Running,
    Done,
    Error,
}

/// One `/tools` inventory row. Field order matches the Node object literal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostToolEntry {
    pub kind: ToolKind,
    pub name: String,
    pub desc: String,
    pub state: ToolState,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage_default: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overridden: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

impl HostToolEntry {
    /// A registered built-in tool row.
    pub fn builtin(name: impl Into<String>, desc: impl Into<String>) -> Self {
        Self {
            kind: ToolKind::Tool,
            name: name.into(),
            desc: desc.into(),
            state: ToolState::Loaded,
            usage: None,
            usage_default: None,
            overridden: None,
            source: Some("builtin".to_owned()),
        }
    }
}

/// Source of the rows `/tools` serves.
pub trait ToolInventory: Send + Sync {
    fn entries(&self) -> Vec<HostToolEntry>;
}

/// A host with no registry yet.
#[derive(Debug, Default, Clone, Copy)]
pub struct EmptyInventory;

impl ToolInventory for EmptyInventory {
    fn entries(&self) -> Vec<HostToolEntry> {
        Vec::new()
    }
}

/// A fixed inventory, used by tests and by a future kernel adapter.
#[derive(Debug, Clone, Default)]
pub struct StaticInventory {
    entries: Vec<HostToolEntry>,
}

impl StaticInventory {
    pub fn new(entries: Vec<HostToolEntry>) -> Self {
        Self { entries }
    }
}

impl ToolInventory for StaticInventory {
    fn entries(&self) -> Vec<HostToolEntry> {
        self.entries.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rows_round_trip_with_camel_case_optionals() {
        let entry = HostToolEntry {
            kind: ToolKind::Mcp,
            name: "weather".into(),
            desc: "stdio · 2 tools".into(),
            state: ToolState::Loaded,
            usage: Some("when it rains".into()),
            usage_default: Some("".into()),
            overridden: Some(true),
            source: Some("mcp".into()),
        };
        assert_eq!(
            serde_json::to_value(&entry).expect("serialize"),
            json!({
                "kind": "mcp",
                "name": "weather",
                "desc": "stdio · 2 tools",
                "state": "loaded",
                "usage": "when it rains",
                "usageDefault": "",
                "overridden": true,
                "source": "mcp",
            })
        );
    }

    #[test]
    fn absent_optionals_stay_absent() {
        let entry = HostToolEntry::builtin("shell::exec", "run a command");
        let value = serde_json::to_value(&entry).expect("serialize");
        assert_eq!(
            value,
            json!({
                "kind": "tool",
                "name": "shell::exec",
                "desc": "run a command",
                "state": "loaded",
                "source": "builtin",
            })
        );
        assert!(value.get("usage").is_none());
    }

    #[test]
    fn empty_inventory_has_no_rows() {
        assert_eq!(EmptyInventory.entries(), Vec::new());
        let static_rows = StaticInventory::new(vec![HostToolEntry::builtin("a", "b")]);
        assert_eq!(static_rows.entries().len(), 1);
    }
}
