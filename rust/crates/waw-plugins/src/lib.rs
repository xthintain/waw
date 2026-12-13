//! `waw-plugins`: plugin hub records, slots, and the process-backed MCP
//! client lifecycle for the WAW backend rewrite.
//!
//! Batch 1 (T011) is a skeleton. It stores what the plugin hub knows, parses
//! plugin manifests, and drives an MCP server child process. It adds no HTTP
//! routes, touches no database, and does not replace the Node plugin hub.
//!
//! ## The Node boundary (AUDIT A-09)
//!
//! Third-party plugins and MCP servers are JavaScript programs. This crate
//! never embeds, transpiles, links, or evaluates their code. A server runs
//! only as an external child process started from
//! [`mcp::McpServerConfig::command`] (usually `node` or `npx`) through
//! [`tokio::process::Command`], speaking newline-delimited JSON-RPC 2.0 over
//! stdin/stdout exactly like `StdioClientTransport` in the TypeScript hub.
//!
//! The process boundary is bounded: `shell = false`, the MCP SDK's environment
//! allow-list instead of the full parent environment, a 10 MiB message cap, a
//! connect/request timeout (default 120_000 ms, overridable with
//! `MCP_CONNECT_TIMEOUT_MS`), kill on drop, and a graceful stdin close before
//! SIGKILL. A missing Node runtime is reported honestly by naming the command
//! and PATH instead of pretending the plugin ran. Until Phase 5 the TypeScript
//! hub stays the live path.
//!
//! ## Preserved observable state
//!
//! [`store::PluginHubStore`] reads and writes the same `{ "entries": [...] }`
//! file as `data/plugin-hub.json`; [`slot::PluginSlotStore`] reads and writes
//! the same `{ queue, usage, updatedAt }` file as `data/plugin-slots.json`.
//! Unknown config fields survive because [`types::InstallRecord::config`]
//! stays raw JSON. Status and validation strings the hub surfaces to clients
//! (inspection results, config validation, missing plugin, reserved names)
//! are reproduced byte-for-byte in [`lifecycle`] and [`error`].
//!
//! ## Not implemented in Batch 1
//!
//! npm/GitHub/ClawHub installers, market search, import parsers, idle timers,
//! process supervision loops, and the `PluginHubService` orchestration are
//! Phase 5. This crate exposes the state and lifecycle seams those pieces
//! will use; approval, deny-list, and path policy stay in the host policy
//! layer, not here.

pub mod atomic_file;
pub mod clock;
pub mod error;
pub mod lifecycle;
pub mod manifest;
pub mod mcp;
pub mod registry;
pub mod runtime;
pub mod slot;
pub mod store;
pub mod types;

pub use clock::{Clock, SystemClock};
pub use error::PluginError;
pub use lifecycle::{inspect_command, inspect_stored_plugin, InspectResult};
pub use manifest::{read_plugin_manifest, PluginManifest, MANIFEST_CANDIDATES};
pub use mcp::{
    BoxFuture, ExitInfo, InitializeOutcome, McpClient, McpConnectOptions, McpConnection, McpError,
    McpServerConfig, McpTool, ServerInfo, DEFAULT_MAX_MESSAGE_BYTES, DEFAULT_TIMEOUT,
    LATEST_PROTOCOL_VERSION,
};
pub use registry::PluginRegistry;
pub use slot::{
    bump_usage, empty_slot_state, normalize_slot_state, select_default_loaded_ids, PluginSlotState,
    PluginSlotStore,
};
pub use store::PluginHubStore;
pub use types::{
    HubEntry, InstallRecord, McpHubConfigView, PluginHubStatus, PluginKind, PluginRuntimeState,
    BUILTIN_PLUGIN_ID, LOCAL_INSTALL_PENDING_COMMAND, NOT_CONNECTED_MESSAGE, PENDING_LOAD_MESSAGE,
    RESERVED_PLUGIN_NAMES,
};
