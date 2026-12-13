//! MCP client errors.
//!
//! Protocol failures keep the MCP SDK's observable wording so a status
//! message that used to come from `McpError` still reads the same:
//! `MCP error {code}: {message}`, `MCP error -32000: Connection closed`,
//! `MCP error -32001: Request timed out`, and
//! `ReadBuffer exceeded maximum size of {n} bytes`.
//!
//! A failed spawn cannot match libuv's exact text, so it says what actually
//! happened and names the server and command (see [`crate::runtime`]).

/// Failure to start, drive, or decode an MCP server.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum McpError {
    /// `command` was empty; the hub's validation message is reused.
    #[error("MCP command 为空")]
    EmptyCommand,

    /// The child process could not start.
    #[error("MCP server \"{server}\" failed to connect: {reason}")]
    Spawn { server: String, reason: String },

    /// The child exited or the client was closed; pending calls failed.
    #[error("MCP error -32000: Connection closed")]
    ConnectionClosed,

    /// A request was not answered within its budget. The message matches the
    /// SDK; `method` and `timeout_ms` stay available for diagnostics.
    #[error("MCP error -32001: Request timed out")]
    Timeout { method: String, timeout_ms: u64 },

    /// The server answered a JSON-RPC error.
    #[error("MCP error {code}: {message}")]
    Rpc { code: i64, message: String },

    /// The peer sent something that is not a JSON-RPC object or a result
    /// this client can use.
    #[error("MCP protocol error: {0}")]
    Protocol(String),

    /// A newline-delimited message exceeded the bounded buffer.
    #[error("ReadBuffer exceeded maximum size of {max} bytes")]
    BufferTooLarge { max: usize },

    /// The child ignored stdin EOF and lived past the grace period.
    #[error("MCP server \"{server}\" did not exit within {grace_ms}ms")]
    ShutdownTimeout { server: String, grace_ms: u64 },

    /// An I/O or serialization failure on the pipe.
    #[error("{0}")]
    Io(String),
}

impl McpError {
    /// Convenience for protocol-shape failures.
    pub fn protocol(message: impl Into<String>) -> Self {
        Self::Protocol(message.into())
    }

    /// Whether the connection can no longer be used.
    pub fn is_closed(&self) -> bool {
        matches!(self, Self::ConnectionClosed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protocol_strings_match_the_sdk() {
        assert_eq!(
            McpError::ConnectionClosed.to_string(),
            "MCP error -32000: Connection closed"
        );
        assert_eq!(
            McpError::Timeout {
                method: "tools/list".into(),
                timeout_ms: 120_000
            }
            .to_string(),
            "MCP error -32001: Request timed out"
        );
        assert_eq!(
            McpError::Rpc {
                code: -32601,
                message: "Method not found".into()
            }
            .to_string(),
            "MCP error -32601: Method not found"
        );
        assert_eq!(
            McpError::BufferTooLarge { max: 10 }.to_string(),
            "ReadBuffer exceeded maximum size of 10 bytes"
        );
    }

    #[test]
    fn spawn_errors_name_the_server_and_command() {
        let error = McpError::Spawn {
            server: "needs-node".into(),
            reason: "command not found: \"node\"".into(),
        };
        assert_eq!(
            error.to_string(),
            "MCP server \"needs-node\" failed to connect: command not found: \"node\""
        );
    }
}
