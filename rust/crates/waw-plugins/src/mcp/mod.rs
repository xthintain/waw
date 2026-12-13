//! MCP client seam and process lifecycle.
//!
//! [`McpClient`] is the port the plugin hub composes against; the real
//! implementation is [`McpConnection`], which owns a child process. Keeping
//! the trait object-safe (boxed futures, no `async-trait` dependency) lets a
//! host or a test substitute a connection without spawning anything.
//!
//! Only `waw-contracts` types cross this boundary: `CallToolResult` out, no
//! Node package in. See the crate docs for the Node boundary.

use std::future::Future;
use std::pin::Pin;

use serde_json::Value;
use waw_contracts::tools::CallToolResult;

mod config;
mod connection;
mod error;
mod protocol;

pub use config::McpServerConfig;
pub use connection::{
    ExitInfo, McpConnectOptions, McpConnection, DEFAULT_SHUTDOWN_GRACE, DEFAULT_TIMEOUT,
};
pub use error::McpError;
pub use protocol::{
    InitializeOutcome, McpTool, ServerInfo, CLIENT_NAME, CLIENT_VERSION, DEFAULT_MAX_MESSAGE_BYTES,
    LATEST_PROTOCOL_VERSION,
};

/// A boxed, sendable future used by the [`McpClient`] port.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The narrow MCP surface the plugin hub needs.
///
/// `initialize` is part of construction ([`McpConnection::connect`]); the port
/// exposes the operations that happen while a plugin is live.
pub trait McpClient: Send + Sync {
    /// The configured server name, for logs and status messages.
    fn server_name(&self) -> &str;

    /// List the server's tools, keeping each raw `inputSchema`.
    fn list_tools(&self) -> BoxFuture<'_, Result<Vec<McpTool>, McpError>>;

    /// Call one tool and normalize the result into the frozen shape.
    fn call_tool<'a>(
        &'a self,
        name: &'a str,
        arguments: Value,
    ) -> BoxFuture<'a, Result<CallToolResult, McpError>>;

    /// Close the connection; the second call is a no-op.
    fn close(&self) -> BoxFuture<'_, Result<(), McpError>>;
}
