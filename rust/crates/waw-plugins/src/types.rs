//! Plugin hub records and their wire shapes.
//!
//! Mirrors `packages/shared-types/src/plugins.ts` (`PluginKind`,
//! `PluginHubStatus`, `PluginHubEntry`) and
//! `services/agent-service/src/business/plugin-hub/plugin-hub-store.ts`
//! (`StoredPluginHubEntry`). `config` stays [`serde_json::Value`] on purpose:
//! an install record written by Node can carry fields this crate does not know
//! (`installPath`, `discoveredTools`, future additions), and rewriting the
//! state file must not silently drop them.
//!
//! These DTOs are not yet in `waw-contracts`; T002 froze auth/agent/LLM/tool
//! contracts and T011 may not edit that crate. Moving them there later is a
//! mechanical change and does not alter the JSON names below.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use waw_contracts::tools::ToolDefinition;

/// Builtin tool pack id (`builtin-ids.ts`). Synthetic, never stored.
pub const BUILTIN_PLUGIN_ID: &str = "hub:builtin";

/// Placeholder command for an npm entry whose package is not installed yet
/// (`plugin-ref-resolver.ts`).
pub const LOCAL_INSTALL_PENDING_COMMAND: &str = "(local-install)";

/// Status message shown for a stored entry whose process is not running.
pub const PENDING_LOAD_MESSAGE: &str = "未启用进程；search/load 后才会拉起";

/// Status message shown for an active MCP entry with no live connection.
pub const NOT_CONNECTED_MESSAGE: &str = "进程未连接";

/// Names the hub refuses to install (`plugin-hub-install.ts`).
pub const RESERVED_PLUGIN_NAMES: [&str; 3] = [
    "内置工具",
    "SyntaxGuard（语法自动检查）",
    "LineCountGuard（行数守卫）",
];

/// Plugin Hub aggregate kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginKind {
    Mcp,
    Skill,
    Plugin,
    Hook,
}

impl PluginKind {
    /// Whether this kind owns an external process.
    pub fn has_process(self) -> bool {
        matches!(self, Self::Mcp)
    }
}

/// Hub entry runtime status. Only MCP entries reach `connected`/`error`;
/// file-backed kinds stay `installed`/`disabled`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginHubStatus {
    #[default]
    Installed,
    Connected,
    Error,
    Disabled,
}

/// One persisted install record (`StoredPluginHubEntry`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRecord {
    pub id: String,
    pub kind: PluginKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Raw `PluginHubConfig`; unknown fields are preserved verbatim.
    pub config: Value,
    pub installed_at: String,
    pub updated_at: String,
}

/// Live runtime state for one entry. Process handles live with the MCP
/// client; this only records what the hub can observe.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PluginRuntimeState {
    pub status: PluginHubStatus,
    pub status_message: Option<String>,
    /// Whether an MCP child process is connected.
    pub connected: bool,
    /// Tools discovered on the live connection.
    pub tools: Vec<ToolDefinition>,
    /// `Date.now()` of the last use, if any.
    pub last_used_at: Option<i64>,
    /// Calls currently executing; an idle reaper must not close the process.
    pub in_flight: u32,
}

/// Wire entry returned by `GET /plugin-hub` (`PluginHubEntry`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HubEntry {
    pub id: String,
    pub kind: PluginKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub config: Value,
    pub status: PluginHubStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status_message: Option<String>,
    pub tool_count: usize,
    pub tools: Vec<ToolDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub readonly: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loaded: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub use_count: Option<u64>,
    pub installed_at: String,
    pub updated_at: String,
}

/// Read-only view over one `McpHubConfig` JSON object.
///
/// Never re-serialized back into storage; install records keep the raw
/// [`Value`] so fields this view ignores survive.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct McpHubConfigView {
    pub command: Option<String>,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub install_source: Option<String>,
    pub package_ref: Option<String>,
    pub version: Option<String>,
    pub resolved_version: Option<String>,
    pub install_path: Option<String>,
    pub discovered_tools: Vec<DiscoveredTool>,
}

/// One cached tool name from `config.discoveredTools`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredTool {
    pub name: String,
    pub description: Option<String>,
}

impl McpHubConfigView {
    /// Parse the fields the hub reasons about from a raw config value.
    pub fn from_config(config: &Value) -> Self {
        let Some(object) = config.as_object() else {
            return Self::default();
        };
        let string = |key: &str| object.get(key).and_then(Value::as_str).map(str::to_string);
        let args = object
            .get("args")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let env = object
            .get("env")
            .and_then(Value::as_object)
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|(key, value)| {
                        value.as_str().map(|text| (key.clone(), text.to_string()))
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            command: string("command"),
            args,
            env,
            install_source: string("installSource"),
            package_ref: string("packageRef"),
            version: string("version"),
            resolved_version: string("resolvedVersion"),
            install_path: string("installPath"),
            discovered_tools: crate::lifecycle::read_discovered_tools(config),
        }
    }

    /// The `config.command` trimmed to a non-empty string.
    pub fn command_trimmed(&self) -> Option<&str> {
        self.command
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
    }

    /// `installSource === 'npm' && packageRef` set and the command is still a
    /// placeholder (`assertConfig` in the Node hub).
    pub fn npm_install_pending(&self) -> bool {
        self.install_source.as_deref() == Some("npm")
            && self
                .package_ref
                .as_deref()
                .is_some_and(|text| !text.trim().is_empty())
            && match self.command_trimmed() {
                None => true,
                Some(command) => command == LOCAL_INSTALL_PENDING_COMMAND,
            }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn kinds_and_statuses_use_lowercase_wire_names() {
        assert_eq!(serde_json::to_string(&PluginKind::Mcp).unwrap(), "\"mcp\"");
        assert_eq!(
            serde_json::to_string(&PluginHubStatus::Connected).unwrap(),
            "\"connected\""
        );
        assert_eq!(
            serde_json::from_str::<PluginKind>("\"hook\"").unwrap(),
            PluginKind::Hook
        );
    }

    #[test]
    fn install_record_keeps_unknown_config_fields() {
        let raw = json!({
            "id": "a",
            "kind": "mcp",
            "name": "A",
            "config": { "command": "node", "futureField": { "x": 1 } },
            "installedAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        });
        let record: InstallRecord = serde_json::from_value(raw).unwrap();
        assert_eq!(record.config["futureField"]["x"], 1);
        let back = serde_json::to_value(&record).unwrap();
        assert_eq!(back["config"]["futureField"]["x"], 1);
        assert!(back.get("description").is_none());
    }

    #[test]
    fn npm_pending_command_detection_matches_assert_config() {
        let pending = McpHubConfigView::from_config(&json!({
            "command": LOCAL_INSTALL_PENDING_COMMAND,
            "installSource": "npm",
            "packageRef": "pkg"
        }));
        assert!(pending.npm_install_pending());

        let installed = McpHubConfigView::from_config(&json!({
            "command": "node",
            "installSource": "npm",
            "packageRef": "pkg"
        }));
        assert!(!installed.npm_install_pending());

        let manual = McpHubConfigView::from_config(&json!({ "command": "node" }));
        assert!(!manual.npm_install_pending());
    }
}
