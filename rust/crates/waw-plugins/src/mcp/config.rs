//! MCP server process configuration.
//!
//! Mirrors `McpServerConfig` from
//! `services/agent-service/src/config/mcp-config.ts`: the command, its
//! arguments, and any extra environment variables. The default environment is
//! inherited separately, exactly like the SDK's `StdioClientTransport`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// One external MCP server as configured by the plugin hub / `MCP_SERVERS`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    /// Display name, also the name stamped on error messages.
    pub name: String,
    /// Program to run, usually `node` or `npx`.
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<BTreeMap<String, String>>,
}

impl McpServerConfig {
    /// A server that runs `command` with no arguments.
    pub fn new(name: impl Into<String>, command: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            command: command.into(),
            args: None,
            env: None,
        }
    }

    /// Add command-line arguments.
    pub fn with_args(mut self, args: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.args = Some(args.into_iter().map(Into::into).collect());
        self
    }

    /// Add per-server environment variables (merged over the allow-list).
    pub fn with_env(
        mut self,
        env: impl IntoIterator<Item = (impl Into<String>, impl Into<String>)>,
    ) -> Self {
        let mut map = self.env.unwrap_or_default();
        for (key, value) in env {
            map.insert(key.into(), value.into());
        }
        self.env = Some(map);
        self
    }
}
