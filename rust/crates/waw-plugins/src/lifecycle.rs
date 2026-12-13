//! Inspection and config rules for stored plugins.
//!
//! Mirrors `plugin-runtime-lifecycle.ts` and the `assertConfig` method in
//! `plugin-hub.service.ts`. Every message string here is user-visible in the
//! Node hub, so it is reproduced byte-for-byte.

use std::path::Path;

use serde_json::{Map, Value};
use waw_contracts::tools::ToolDefinition;

use crate::error::PluginError;
use crate::types::{InstallRecord, McpHubConfigView, PluginKind};

/// Default idle TTL for an MCP child process (15 minutes).
pub const DEFAULT_PLUGIN_IDLE_TTL_MS: i64 = 15 * 60 * 1000;

/// Default idle reaper interval (30 seconds).
pub const DEFAULT_PLUGIN_IDLE_CHECK_MS: i64 = 30 * 1000;

/// Outcome of a non-spawning inspection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InspectResult {
    pub ok: bool,
    pub message: String,
}

impl InspectResult {
    fn ok(message: impl Into<String>) -> Self {
        Self {
            ok: true,
            message: message.into(),
        }
    }

    fn fail(message: impl Into<String>) -> Self {
        Self {
            ok: false,
            message: message.into(),
        }
    }
}

/// Check whether `command` looks startable without spawning it.
///
/// A bare program name is accepted (PATH lookup happens at spawn); a path is
/// required to exist. The `installPath` check runs before the command check,
/// exactly like the Node helper.
pub fn inspect_command(command: &str, install_path: Option<&str>) -> InspectResult {
    let command = command.trim();
    if command.is_empty() {
        return InspectResult::fail("MCP command 为空");
    }
    // Node checks the trimmed value but quotes the original in the message.
    if let Some(path) = install_path.filter(|path| !path.trim().is_empty()) {
        if !Path::new(path.trim()).exists() {
            return InspectResult::fail(format!("安装目录不存在: {path}"));
        }
    }
    if (command.contains('/') || command.starts_with('.')) && !Path::new(command).exists() {
        return InspectResult::fail(format!("可执行文件不存在: {command}"));
    }
    InspectResult::ok("配置可启动（未拉起进程）")
}

/// Inspect one stored record by kind.
pub fn inspect_stored_plugin(record: &InstallRecord) -> InspectResult {
    if record.kind == PluginKind::Mcp {
        let config = McpHubConfigView::from_config(&record.config);
        return inspect_command(
            config.command.as_deref().unwrap_or(""),
            config.install_path.as_deref(),
        );
    }
    let path = record
        .config
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if path.is_empty() {
        return InspectResult::fail("skill/plugin 路径为空");
    }
    if !Path::new(path).exists() {
        return InspectResult::fail(format!("路径不存在: {path}"));
    }
    match std::fs::metadata(path) {
        Ok(_) => InspectResult::ok("路径有效（无独立进程）"),
        Err(error) => InspectResult::fail(error.to_string()),
    }
}

/// Mirror `assertConfig`: reject a config missing its kind-required field.
pub fn assert_config(kind: PluginKind, config: &Value) -> Result<(), PluginError> {
    match kind {
        PluginKind::Mcp => {
            let view = McpHubConfigView::from_config(config);
            if !view.npm_install_pending() && view.command_trimmed().is_none() {
                return Err(PluginError::McpCommandRequired);
            }
            Ok(())
        }
        PluginKind::Skill => {
            let path = config
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if path.is_empty() {
                return Err(PluginError::SkillPathRequired);
            }
            Ok(())
        }
        // The Node hub treats every remaining kind (including `hook`) as a
        // package plugin and requires `packageRef`.
        PluginKind::Plugin | PluginKind::Hook => {
            let package_ref = config
                .get("packageRef")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if package_ref.is_empty() {
                return Err(PluginError::PluginPackageRefRequired);
            }
            Ok(())
        }
    }
}

/// Cached tool names from `config.discoveredTools`.
pub fn read_discovered_tools(config: &Value) -> Vec<crate::types::DiscoveredTool> {
    let Some(raw) = config.get("discoveredTools").and_then(Value::as_array) else {
        return Vec::new();
    };
    raw.iter()
        .filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.to_string();
            let description = item
                .get("description")
                .and_then(Value::as_str)
                .map(str::to_string);
            Some(crate::types::DiscoveredTool { name, description })
        })
        .collect()
}

/// Return a copy of `config` with `discoveredTools` replaced.
///
/// Unknown config fields survive; a non-object config becomes a fresh object,
/// matching the JS object spread.
pub fn with_discovered_tools(config: &Value, tools: &[ToolDefinition]) -> Value {
    let mut object = match config {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    let tools: Vec<Value> = tools
        .iter()
        .map(|tool| {
            let mut entry = Map::new();
            entry.insert("name".to_string(), Value::String(tool.name.clone()));
            if let Some(description) = &tool.description {
                entry.insert(
                    "description".to_string(),
                    Value::String(description.clone()),
                );
            }
            Value::Object(entry)
        })
        .collect();
    object.insert("discoveredTools".to_string(), Value::Array(tools));
    Value::Object(object)
}

/// Whether an idle process should be closed.
///
/// An in-flight call always wins; a missing `lastUsedAt` means idle.
pub fn should_idle_unload(
    last_used_at: Option<i64>,
    in_flight: u32,
    now_millis: i64,
    idle_ms: i64,
) -> bool {
    if in_flight > 0 {
        return false;
    }
    let Some(last_used_at) = last_used_at else {
        return true;
    };
    now_millis.saturating_sub(last_used_at) >= idle_ms
}

/// Parse `PLUGIN_IDLE_TTL_MS` (`Number(raw)` finite and > 0, else default).
pub fn plugin_idle_ttl_ms(raw: Option<&str>) -> i64 {
    parse_positive_ms(raw).unwrap_or(DEFAULT_PLUGIN_IDLE_TTL_MS)
}

/// Parse `PLUGIN_IDLE_CHECK_MS` (same rules as the TTL).
pub fn plugin_idle_check_ms(raw: Option<&str>) -> i64 {
    parse_positive_ms(raw).unwrap_or(DEFAULT_PLUGIN_IDLE_CHECK_MS)
}

fn parse_positive_ms(raw: Option<&str>) -> Option<i64> {
    let value = raw?.trim().parse::<f64>().ok()?;
    if value.is_finite() && value > 0.0 {
        Some(value as i64)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::InstallRecord;
    use serde_json::json;

    fn record(kind: PluginKind, config: Value) -> InstallRecord {
        InstallRecord {
            id: "p".into(),
            kind,
            name: "P".into(),
            description: None,
            config,
            installed_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        }
    }

    #[test]
    fn empty_command_reports_the_node_string() {
        let result = inspect_command("  ", None);
        assert!(!result.ok);
        assert_eq!(result.message, "MCP command 为空");
    }

    #[test]
    fn missing_install_path_is_reported_before_the_command_path() {
        let result = inspect_command("/missing/bin", Some("/definitely/missing/dir"));
        assert!(!result.ok);
        assert_eq!(result.message, "安装目录不存在: /definitely/missing/dir");
    }

    #[test]
    fn missing_executable_path_reports_the_node_string() {
        let result = inspect_command("./missing-tool", None);
        assert!(!result.ok);
        assert_eq!(result.message, "可执行文件不存在: ./missing-tool");
    }

    #[test]
    fn bare_command_is_accepted_without_spawning() {
        let result = inspect_command("node", None);
        assert!(result.ok);
        assert_eq!(result.message, "配置可启动（未拉起进程）");
    }

    #[test]
    fn skill_records_require_an_existing_path() {
        let missing = inspect_stored_plugin(&record(PluginKind::Skill, json!({})));
        assert_eq!(missing.message, "skill/plugin 路径为空");

        let missing_path = inspect_stored_plugin(&record(
            PluginKind::Skill,
            json!({"path": "/definitely/missing/skill"}),
        ));
        assert_eq!(
            missing_path.message,
            "路径不存在: /definitely/missing/skill"
        );

        let dir = tempfile::tempdir().unwrap();
        let ok = inspect_stored_plugin(&record(
            PluginKind::Skill,
            json!({"path": dir.path().to_string_lossy()}),
        ));
        assert!(ok.ok);
        assert_eq!(ok.message, "路径有效（无独立进程）");
    }

    #[test]
    fn assert_config_matches_node_errors() {
        assert_eq!(
            assert_config(PluginKind::Mcp, &json!({})).unwrap_err(),
            PluginError::McpCommandRequired
        );
        assert_eq!(
            assert_config(PluginKind::Skill, &json!({})).unwrap_err(),
            PluginError::SkillPathRequired
        );
        assert_eq!(
            assert_config(PluginKind::Plugin, &json!({})).unwrap_err(),
            PluginError::PluginPackageRefRequired
        );
        assert_eq!(
            assert_config(PluginKind::Hook, &json!({})).unwrap_err(),
            PluginError::PluginPackageRefRequired
        );
        assert!(assert_config(
            PluginKind::Mcp,
            &json!({"command": "(local-install)", "installSource": "npm", "packageRef": "pkg"})
        )
        .is_ok());
    }

    #[test]
    fn discovered_tools_round_trip_without_dropping_other_fields() {
        let config = json!({"command": "node", "keep": true});
        let tools = vec![ToolDefinition {
            name: "echo".into(),
            description: Some("Echo".into()),
            input_schema: waw_contracts::tools::ToolInputSchema {
                schema_type: waw_contracts::tools::ToolSchemaType::Object,
                properties: Some(Map::new()),
                required: None,
                additional_properties: None,
            },
            source: Some(waw_contracts::tools::ToolSource::Mcp),
            plugin_id: None,
            plugin_name: None,
            category: None,
            usage: None,
            scope: None,
            remote_handler: None,
        }];
        let next = with_discovered_tools(&config, &tools);
        assert_eq!(next["keep"], true);
        assert_eq!(next["command"], "node");
        assert_eq!(next["discoveredTools"][0]["name"], "echo");
        assert_eq!(read_discovered_tools(&next)[0].name, "echo");
    }

    #[test]
    fn idle_rules_match_should_idle_unload() {
        assert!(should_idle_unload(None, 0, 1_000, 500));
        assert!(!should_idle_unload(None, 1, 1_000, 500));
        assert!(!should_idle_unload(Some(600), 0, 1_000, 500));
        assert!(should_idle_unload(Some(500), 0, 1_000, 500));
    }

    #[test]
    fn env_number_parsing_falls_back_to_defaults() {
        assert_eq!(plugin_idle_ttl_ms(Some("1000")), 1_000);
        assert_eq!(plugin_idle_ttl_ms(Some("0")), DEFAULT_PLUGIN_IDLE_TTL_MS);
        assert_eq!(plugin_idle_ttl_ms(Some("abc")), DEFAULT_PLUGIN_IDLE_TTL_MS);
        assert_eq!(plugin_idle_ttl_ms(None), DEFAULT_PLUGIN_IDLE_TTL_MS);
        assert_eq!(
            plugin_idle_check_ms(Some("-1")),
            DEFAULT_PLUGIN_IDLE_CHECK_MS
        );
    }
}
