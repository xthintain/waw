//! Registry view over install records, runtime state, and slots.
//!
//! This is the state half of `PluginHubService`: it merges
//! [`PluginHubStore`] records with live [`PluginRuntimeState`] and
//! [`PluginSlotState`] to produce the `PluginHubEntry` rows the API returns.
//! It deliberately owns no MCP process: the composition root connects an
//! [`crate::mcp::McpClient`], then reports the result with
//! [`PluginRegistry::mark_connected`] / [`PluginRegistry::mark_error`]. That
//! split is what keeps this crate testable without spawning anything.
//!
//! Synthetic entries (the builtin tool pack, the two builtin hooks, and
//! `env:` servers from `MCP_SERVERS`) are composed by the host service, not
//! stored here. Only [`BUILTIN_PLUGIN_ID`] itself is special-cased, because
//! remove/unload must reject it with the Node error strings.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Map;

use waw_contracts::tools::{ToolDefinition, ToolInputSchema, ToolSchemaType, ToolSource};

use crate::clock::Clock;
use crate::error::PluginError;
use crate::lifecycle::{assert_config, inspect_stored_plugin, read_discovered_tools};
use crate::slot::{bump_usage, PluginSlotState, PluginSlotStore};
use crate::store::PluginHubStore;
use crate::types::{
    HubEntry, InstallRecord, PluginHubStatus, PluginRuntimeState, BUILTIN_PLUGIN_ID,
    NOT_CONNECTED_MESSAGE, PENDING_LOAD_MESSAGE, RESERVED_PLUGIN_NAMES,
};

/// Install records + slots + observed runtime state.
pub struct PluginRegistry {
    store: PluginHubStore,
    slot_store: PluginSlotStore,
    slots: PluginSlotState,
    runtime: HashMap<String, PluginRuntimeState>,
    clock: Arc<dyn Clock>,
}

impl PluginRegistry {
    /// Open the hub state at `store_path` / `slot_path`.
    ///
    /// Like the Node `ready()` path, this loads existing state and does not
    /// spawn processes. The Node bootstrap then clears the queue; doing that
    /// here would silently discard persisted state, so the caller decides.
    pub fn open(
        store_path: impl Into<std::path::PathBuf>,
        slot_path: impl Into<std::path::PathBuf>,
        clock: Arc<dyn Clock>,
    ) -> Self {
        let slot_store = PluginSlotStore::open(slot_path, clock.clone());
        let slots = slot_store.load();
        Self {
            store: PluginHubStore::open(store_path),
            slot_store,
            slots,
            runtime: HashMap::new(),
            clock,
        }
    }

    /// The install-record store.
    pub fn store(&self) -> &PluginHubStore {
        &self.store
    }

    /// The current slot state.
    pub fn slots(&self) -> &PluginSlotState {
        &self.slots
    }

    /// Runtime state for one id.
    pub fn runtime(&self, id: &str) -> Option<&PluginRuntimeState> {
        self.runtime.get(id)
    }

    /// Hub rows for every stored record, in install order.
    pub fn list(&self) -> Vec<HubEntry> {
        self.store
            .entries()
            .iter()
            .map(|record| self.to_hub_entry(record))
            .collect()
    }

    /// One hub row by id.
    pub fn get(&self, id: &str) -> Option<HubEntry> {
        self.store
            .find_by_id(id)
            .map(|record| self.to_hub_entry(record))
    }

    /// Register a new install record.
    ///
    /// Mirrors `install()`'s validation order: config shape, name collision,
    /// reserved name. The row starts `installed` or `error` based on a
    /// non-spawning inspection, exactly like the Node hub after an install.
    pub fn register(&mut self, record: InstallRecord) -> Result<HubEntry, PluginError> {
        assert_config(record.kind, &record.config)?;
        if self.store.find_by_name(&record.name).is_some() {
            return Err(PluginError::NameExists(record.name.clone()));
        }
        if RESERVED_PLUGIN_NAMES.contains(&record.name.as_str()) {
            return Err(PluginError::ReservedName);
        }
        let inspected = inspect_stored_plugin(&record);
        self.store.upsert(record.clone())?;
        self.runtime.insert(
            record.id.clone(),
            PluginRuntimeState {
                status: if inspected.ok {
                    PluginHubStatus::Installed
                } else {
                    PluginHubStatus::Error
                },
                status_message: Some(inspected.message),
                ..PluginRuntimeState::default()
            },
        );
        Ok(self.to_hub_entry(&record))
    }

    /// Remove an install record and every trace of its runtime state.
    pub fn remove(&mut self, id: &str) -> Result<(), PluginError> {
        if id == BUILTIN_PLUGIN_ID {
            return Err(PluginError::BuiltinCannotRemove);
        }
        if id.starts_with("env:") {
            return Err(PluginError::EnvRemove);
        }
        if self.store.find_by_id(id).is_none() {
            return Err(PluginError::NotFound(id.to_string()));
        }
        self.store.remove(id)?;
        self.runtime.remove(id);
        self.slots.queue.retain(|queued| queued != id);
        self.slots.usage.shift_remove(id);
        self.persist_slots()
    }

    /// Re-run the non-spawning inspection and store its result.
    pub fn mark_inspected(&mut self, id: &str) -> Result<(), PluginError> {
        let inspected = {
            let record = self
                .store
                .find_by_id(id)
                .ok_or_else(|| PluginError::NotFound(id.to_string()))?;
            inspect_stored_plugin(record)
        };
        self.runtime.insert(
            id.to_string(),
            PluginRuntimeState {
                status: if inspected.ok {
                    PluginHubStatus::Installed
                } else {
                    PluginHubStatus::Error
                },
                status_message: Some(inspected.message),
                ..PluginRuntimeState::default()
            },
        );
        Ok(())
    }

    /// Record a successful MCP connection and add the plugin to the queue.
    ///
    /// The process itself is owned by the caller; this only records what the
    /// hub can observe.
    pub fn mark_connected(
        &mut self,
        id: &str,
        tools: Vec<ToolDefinition>,
    ) -> Result<(), PluginError> {
        self.runtime.insert(
            id.to_string(),
            PluginRuntimeState {
                status: PluginHubStatus::Connected,
                status_message: None,
                connected: true,
                tools,
                last_used_at: Some(self.clock.now_millis()),
                in_flight: 0,
            },
        );
        if !self.slots.queue.iter().any(|queued| queued == id) {
            self.slots.queue.push(id.to_string());
            self.persist_slots()?;
        }
        Ok(())
    }

    /// Record a failed connect / crash without starting anything.
    pub fn mark_error(&mut self, id: &str, message: impl Into<String>) {
        self.runtime.insert(
            id.to_string(),
            PluginRuntimeState {
                status: PluginHubStatus::Error,
                status_message: Some(message.into()),
                ..PluginRuntimeState::default()
            },
        );
    }

    /// Push an id onto the activation queue (process start is the caller's
    /// job).
    pub fn activate(&mut self, id: &str) -> Result<(), PluginError> {
        if self.store.find_by_id(id).is_none() {
            return Err(PluginError::NotFound(id.to_string()));
        }
        if !self.slots.queue.iter().any(|queued| queued == id) {
            self.slots.queue.push(id.to_string());
            self.persist_slots()?;
        }
        Ok(())
    }

    /// Take an id off the activation queue.
    pub fn deactivate(&mut self, id: &str) -> Result<(), PluginError> {
        if id == BUILTIN_PLUGIN_ID || id.starts_with("env:") {
            return Err(PluginError::CannotUnloadBuiltin);
        }
        let before = self.slots.queue.len();
        self.slots.queue.retain(|queued| queued != id);
        if self.slots.queue.len() != before {
            self.persist_slots()?;
        }
        Ok(())
    }

    /// Whether the entry's process is considered live.
    pub fn is_loaded(&self, id: &str) -> bool {
        if id == BUILTIN_PLUGIN_ID {
            return true;
        }
        let queued = self.slots.queue.iter().any(|queued| queued == id);
        match self.store.find_by_id(id) {
            Some(record) if record.kind.has_process() => {
                let runtime = self.runtime.get(id);
                queued
                    && runtime.is_some_and(|runtime| {
                        runtime.status == PluginHubStatus::Connected && runtime.connected
                    })
            }
            Some(_) => queued,
            None => false,
        }
    }

    /// Cumulative tool-call count for one plugin.
    pub fn use_count(&self, id: &str) -> u64 {
        self.slots
            .usage
            .get(id)
            .copied()
            .filter(|count| *count > 0)
            .map(|count| count as u64)
            .unwrap_or(0)
    }

    /// Count one tool call (stored plugins only, like `recordToolUse`).
    pub fn record_tool_use(&mut self, id: &str) -> Result<(), PluginError> {
        if id == BUILTIN_PLUGIN_ID || id.starts_with("env:") {
            return Ok(());
        }
        if self.store.find_by_id(id).is_none() {
            return Ok(());
        }
        self.touch(id);
        bump_usage(&mut self.slots.usage, id);
        self.persist_slots()
    }

    /// Mark one external call as started (idle reaping must wait).
    pub fn note_call_start(&mut self, id: &str) {
        if id == BUILTIN_PLUGIN_ID {
            return;
        }
        if let Some(runtime) = self.runtime.get_mut(id) {
            runtime.in_flight = runtime.in_flight.saturating_add(1);
            runtime.last_used_at = Some(self.clock.now_millis());
        }
    }

    /// Mark one external call as finished.
    pub fn note_call_end(&mut self, id: &str) {
        if id == BUILTIN_PLUGIN_ID {
            return;
        }
        if let Some(runtime) = self.runtime.get_mut(id) {
            runtime.in_flight = runtime.in_flight.saturating_sub(1);
            runtime.last_used_at = Some(self.clock.now_millis());
        }
    }

    /// Find the plugin that advertises `tool_name`, live or cached.
    pub fn find_id_for_tool_name(&self, tool_name: &str) -> Option<String> {
        for (id, runtime) in &self.runtime {
            if runtime.tools.iter().any(|tool| tool.name == tool_name) {
                return Some(id.clone());
            }
        }
        self.store.entries().iter().find_map(|record| {
            read_discovered_tools(&record.config)
                .iter()
                .any(|tool| tool.name == tool_name)
                .then(|| record.id.clone())
        })
    }

    /// Build the wire row for one record, matching `toHubEntry` field rules.
    pub fn to_hub_entry(&self, record: &InstallRecord) -> HubEntry {
        let loaded = self.is_loaded(&record.id);
        let runtime = self.runtime.get(&record.id);
        let live_tools = runtime
            .map(|runtime| runtime.tools.clone())
            .unwrap_or_default();
        let tools = if live_tools.is_empty() {
            read_discovered_tools(&record.config)
                .into_iter()
                .map(|tool| cached_tool_definition(record, tool.name, tool.description))
                .collect()
        } else {
            live_tools
        };

        let status = if loaded {
            runtime
                .map(|runtime| runtime.status)
                .unwrap_or(if record.kind.has_process() {
                    PluginHubStatus::Error
                } else {
                    PluginHubStatus::Installed
                })
        } else if runtime.is_some_and(|runtime| runtime.status == PluginHubStatus::Error) {
            PluginHubStatus::Error
        } else {
            PluginHubStatus::Installed
        };

        let status_message = if loaded {
            runtime
                .and_then(|runtime| runtime.status_message.clone())
                .or_else(|| {
                    (record.kind.has_process() && !runtime.is_some_and(|runtime| runtime.connected))
                        .then(|| NOT_CONNECTED_MESSAGE.to_string())
                })
        } else {
            runtime
                .and_then(|runtime| runtime.status_message.clone())
                .or_else(|| Some(PENDING_LOAD_MESSAGE.to_string()))
        };

        HubEntry {
            id: record.id.clone(),
            kind: record.kind,
            name: record.name.clone(),
            description: record.description.clone(),
            config: record.config.clone(),
            status,
            status_message,
            tool_count: tools.len(),
            tools,
            readonly: Some(false),
            loaded: Some(loaded),
            use_count: Some(self.use_count(&record.id)),
            installed_at: record.installed_at.clone(),
            updated_at: record.updated_at.clone(),
        }
    }

    fn touch(&mut self, id: &str) {
        if let Some(runtime) = self.runtime.get_mut(id) {
            runtime.last_used_at = Some(self.clock.now_millis());
        }
    }

    fn persist_slots(&mut self) -> Result<(), PluginError> {
        let current = self.slots.clone();
        self.slots = self.slot_store.save(current)?;
        Ok(())
    }
}

/// Tool row synthesized from a cached `discoveredTools` entry, matching the
/// empty object schema the Node hub emits for offline plugins.
fn cached_tool_definition(
    record: &InstallRecord,
    name: String,
    description: Option<String>,
) -> ToolDefinition {
    // Kept empty; the schema cache only ever stored names/descriptions.
    ToolDefinition {
        name,
        description,
        input_schema: ToolInputSchema {
            schema_type: ToolSchemaType::Object,
            properties: Some(Map::new()),
            required: None,
            additional_properties: None,
        },
        source: Some(ToolSource::Mcp),
        plugin_id: Some(record.id.clone()),
        plugin_name: Some(record.name.clone()),
        category: None,
        usage: None,
        scope: None,
        remote_handler: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clock::Clock;
    use crate::types::{PluginKind, LOCAL_INSTALL_PENDING_COMMAND};
    use serde_json::{json, Map};
    use tempfile::tempdir;

    struct FixedClock(&'static str, i64);

    impl Clock for FixedClock {
        fn now_iso8601(&self) -> String {
            self.0.to_string()
        }

        fn now_millis(&self) -> i64 {
            self.1
        }
    }

    fn registry() -> (tempfile::TempDir, PluginRegistry) {
        let dir = tempdir().unwrap();
        let registry = PluginRegistry::open(
            dir.path().join("plugin-hub.json"),
            dir.path().join("plugin-slots.json"),
            Arc::new(FixedClock("2026-01-01T00:00:00.000Z", 1_000)),
        );
        (dir, registry)
    }

    fn mcp_record(id: &str, name: &str, command: &str) -> InstallRecord {
        InstallRecord {
            id: id.into(),
            kind: PluginKind::Mcp,
            name: name.into(),
            description: None,
            config: json!({ "command": command }),
            installed_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        }
    }

    #[test]
    fn register_reports_install_state_and_node_messages() {
        let (_dir, mut registry) = registry();
        let entry = registry.register(mcp_record("a", "A", "node")).unwrap();
        assert_eq!(entry.status, PluginHubStatus::Installed);
        assert_eq!(
            entry.status_message.as_deref(),
            Some("配置可启动（未拉起进程）")
        );
        assert_eq!(entry.loaded, Some(false));
        assert_eq!(entry.use_count, Some(0));
        assert_eq!(entry.tool_count, 0);

        let broken = registry
            .register(mcp_record("b", "B", "/missing/command"))
            .unwrap();
        assert_eq!(broken.status, PluginHubStatus::Error);
        assert_eq!(
            broken.status_message.as_deref(),
            Some("可执行文件不存在: /missing/command")
        );
    }

    #[test]
    fn register_rejects_duplicate_reserved_and_invalid_configs() {
        let (_dir, mut registry) = registry();
        registry.register(mcp_record("a", "A", "node")).unwrap();

        assert_eq!(
            registry.register(mcp_record("b", "A", "node")).unwrap_err(),
            PluginError::NameExists("A".into())
        );
        assert_eq!(
            registry
                .register(mcp_record("c", "内置工具", "node"))
                .unwrap_err(),
            PluginError::ReservedName
        );
        let mut missing_command = mcp_record("d", "D", " ");
        missing_command.config = json!({});
        assert_eq!(
            registry.register(missing_command).unwrap_err(),
            PluginError::McpCommandRequired
        );
        // A pending npm install is valid without a command.
        let mut pending = mcp_record("e", "E", "");
        pending.config = json!({
            "command": LOCAL_INSTALL_PENDING_COMMAND,
            "installSource": "npm",
            "packageRef": "pkg"
        });
        assert!(registry.register(pending).is_ok());
    }

    #[test]
    fn connected_plugins_are_queued_and_expose_tools() {
        let (_dir, mut registry) = registry();
        registry.register(mcp_record("a", "A", "node")).unwrap();
        let tool = ToolDefinition {
            name: "echo".into(),
            description: Some("Echo".into()),
            input_schema: ToolInputSchema {
                schema_type: ToolSchemaType::Object,
                properties: Some(Map::new()),
                required: None,
                additional_properties: None,
            },
            source: Some(ToolSource::Mcp),
            plugin_id: Some("a".into()),
            plugin_name: Some("A".into()),
            category: None,
            usage: None,
            scope: None,
            remote_handler: None,
        };
        registry.mark_connected("a", vec![tool]).unwrap();

        let entry = registry.get("a").unwrap();
        assert_eq!(entry.status, PluginHubStatus::Connected);
        assert_eq!(entry.loaded, Some(true));
        assert_eq!(entry.tool_count, 1);
        assert!(entry.status_message.is_none());
        assert_eq!(registry.slots().queue, ["a"]);
        assert_eq!(registry.find_id_for_tool_name("echo").as_deref(), Some("a"));

        registry.record_tool_use("a").unwrap();
        assert_eq!(registry.get("a").unwrap().use_count, Some(1));
    }

    #[test]
    fn cached_tools_are_exposed_while_the_process_is_down() {
        let (_dir, mut registry) = registry();
        let mut record = mcp_record("a", "A", "node");
        record.config = json!({
            "command": "node",
            "discoveredTools": [{"name": "echo", "description": "Echo"}]
        });
        registry.register(record).unwrap();
        let entry = registry.get("a").unwrap();
        assert_eq!(entry.tool_count, 1);
        assert_eq!(entry.tools[0].name, "echo");
        assert_eq!(entry.tools[0].source, Some(ToolSource::Mcp));
        assert_eq!(
            entry.status_message.as_deref(),
            Some("配置可启动（未拉起进程）")
        );
    }

    #[test]
    fn remove_uses_node_errors_and_cleans_slots() {
        let (_dir, mut registry) = registry();
        registry.register(mcp_record("a", "A", "node")).unwrap();
        registry.mark_connected("a", Vec::new()).unwrap();
        registry.record_tool_use("a").unwrap();

        assert_eq!(
            registry.remove(BUILTIN_PLUGIN_ID).unwrap_err(),
            PluginError::BuiltinCannotRemove
        );
        assert_eq!(
            registry.remove("env:github").unwrap_err(),
            PluginError::EnvRemove
        );
        assert_eq!(
            registry.remove("missing").unwrap_err(),
            PluginError::NotFound("missing".into())
        );

        registry.remove("a").unwrap();
        assert!(registry.store().entries().is_empty());
        assert!(registry.slots().queue.is_empty());
        assert!(registry.slots().usage.is_empty());
    }

    #[test]
    fn error_state_survives_and_reports_the_pending_message_when_unloaded() {
        let (_dir, mut registry) = registry();
        registry.register(mcp_record("a", "A", "node")).unwrap();
        registry.mark_error("a", "boom");
        let entry = registry.get("a").unwrap();
        assert_eq!(entry.status, PluginHubStatus::Error);
        assert_eq!(entry.status_message.as_deref(), Some("boom"));
        assert_eq!(entry.loaded, Some(false));
    }

    #[test]
    fn deactivate_rejects_builtin_and_env_ids() {
        let (_dir, mut registry) = registry();
        assert_eq!(
            registry.deactivate(BUILTIN_PLUGIN_ID).unwrap_err(),
            PluginError::CannotUnloadBuiltin
        );
        assert_eq!(
            registry.deactivate("env:x").unwrap_err(),
            PluginError::CannotUnloadBuiltin
        );
    }
}
