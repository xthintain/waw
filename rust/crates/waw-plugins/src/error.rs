//! Errors surfaced by the plugin hub state layer.
//!
//! Every `Display` string that the Node hub also exposes is reproduced
//! byte-for-byte: `plugin not found: {id}`, `plugin name already exists:
//! {name}`, `reserved plugin name`, `builtin plugin cannot be removed`,
//! `env-configured MCP must be removed from MCP_SERVERS`, `MCP command is
//! required`, `skill path is required`, and `plugin packageRef is required`.
//! See `services/agent-service/src/business/plugin-hub/plugin-hub.service.ts`.

/// A failure in registry, slot, or manifest handling.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum PluginError {
    /// No install record has this id.
    #[error("plugin not found: {0}")]
    NotFound(String),

    /// An install record already uses this name.
    #[error("plugin name already exists: {0}")]
    NameExists(String),

    /// The builtin tool pack's name is reserved.
    #[error("reserved plugin name")]
    ReservedName,

    /// The builtin entry cannot be updated.
    #[error("builtin plugin is readonly")]
    BuiltinReadonly,

    /// The builtin entry cannot be removed.
    #[error("builtin plugin cannot be removed")]
    BuiltinCannotRemove,

    /// `env:` entries come from `MCP_SERVERS`; only config changes can remove
    /// them.
    #[error("env-configured MCP must be removed from MCP_SERVERS")]
    EnvRemove,

    /// Builtin and env entries cannot be unloaded.
    #[error("cannot unload builtin/env plugin")]
    CannotUnloadBuiltin,

    /// An `mcp` entry has neither a command nor a pending npm install.
    #[error("MCP command is required")]
    McpCommandRequired,

    /// A `skill` entry has no `config.path`.
    #[error("skill path is required")]
    SkillPathRequired,

    /// A `plugin`/`hook` entry has no `config.packageRef`.
    #[error("plugin packageRef is required")]
    PluginPackageRefRequired,

    /// A plugin id failed the host's id charset rule.
    #[error("invalid plugin id: {0}")]
    InvalidId(String),

    /// Reading or atomically writing a state file failed.
    #[error("plugin state write failed for {path}: {message}")]
    Store { path: String, message: String },
}

impl PluginError {
    /// The user-facing message, identical to [`Display`](std::fmt::Display).
    pub fn message(&self) -> String {
        self.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observable_strings_match_the_node_hub() {
        assert_eq!(
            PluginError::NotFound("p1".into()).to_string(),
            "plugin not found: p1"
        );
        assert_eq!(
            PluginError::NameExists("demo".into()).to_string(),
            "plugin name already exists: demo"
        );
        assert_eq!(
            PluginError::ReservedName.to_string(),
            "reserved plugin name"
        );
        assert_eq!(
            PluginError::BuiltinCannotRemove.to_string(),
            "builtin plugin cannot be removed"
        );
        assert_eq!(
            PluginError::EnvRemove.to_string(),
            "env-configured MCP must be removed from MCP_SERVERS"
        );
        assert_eq!(
            PluginError::McpCommandRequired.to_string(),
            "MCP command is required"
        );
        assert_eq!(
            PluginError::SkillPathRequired.to_string(),
            "skill path is required"
        );
        assert_eq!(
            PluginError::PluginPackageRefRequired.to_string(),
            "plugin packageRef is required"
        );
    }
}
