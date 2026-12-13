//! Process-backed MCP lifecycle tests against `fake-mcp-server`.
//!
//! Covers the four failure modes named in T011 — missing runtime, timeout,
//! crash, clean shutdown — plus normal initialize/list/call, JSON-RPC error
//! mapping, and the object-safe client port.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use waw_contracts::tools::{CallToolResult, ToolContent};
use waw_plugins::mcp::{
    McpClient, McpConnectOptions, McpConnection, McpError, McpServerConfig, McpTool,
    DEFAULT_MAX_MESSAGE_BYTES, LATEST_PROTOCOL_VERSION,
};

fn fake(mode: &str) -> McpServerConfig {
    McpServerConfig::new("fake", env!("CARGO_BIN_EXE_fake-mcp-server")).with_args([mode])
}

fn options(timeout_ms: u64) -> McpConnectOptions {
    McpConnectOptions {
        timeout: Duration::from_millis(timeout_ms),
        max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
        grace: Duration::from_millis(100),
    }
}

#[tokio::test]
async fn initialize_lists_tools_and_calls_them() {
    let connection = McpConnection::connect(fake("normal"), options(5_000))
        .await
        .expect("connect");

    let outcome = connection.initialize_outcome().expect("handshake outcome");
    assert_eq!(
        outcome.protocol_version.as_deref(),
        Some(LATEST_PROTOCOL_VERSION)
    );
    assert_eq!(
        outcome
            .server_info
            .as_ref()
            .and_then(|info| info.name.as_deref()),
        Some("fake-mcp")
    );

    let tools: Vec<McpTool> = connection.list_tools().await.expect("tools/list");
    assert_eq!(tools.len(), 4);
    assert_eq!(tools[0].name, "echo");
    assert_eq!(tools[0].description.as_deref(), Some("Echo a message"));

    let definition = tools[0]
        .to_definition("plugin-1", "Fake")
        .expect("definition");
    assert_eq!(definition.plugin_id.as_deref(), Some("plugin-1"));
    assert_eq!(
        definition.input_schema.required.as_deref(),
        Some(&["message".to_string()][..])
    );

    let result = connection
        .call_tool("echo", json!({ "message": "hello" }))
        .await
        .expect("tools/call");
    assert_eq!(
        result.content,
        vec![ToolContent::Text {
            text: "hello".into()
        }]
    );
    assert_eq!(result.is_error, None);

    let image = connection
        .call_tool("image", json!({}))
        .await
        .expect("image call");
    let ToolContent::Text { text } = &image.content[0] else {
        panic!("non-text blocks become text");
    };
    assert!(text.contains("\"type\":\"image\""), "unexpected: {text}");
    assert_eq!(image.is_error, Some(false));

    let missing = connection
        .call_tool("unknown-tool", json!({}))
        .await
        .expect_err("unknown tool");
    assert_eq!(missing.to_string(), "MCP error -32602: Unknown tool");

    connection.shutdown().await.expect("shutdown");
}

#[tokio::test]
async fn missing_node_binary_is_reported_honestly() {
    let empty_path = tempfile::tempdir().unwrap();
    let mut env = BTreeMap::new();
    env.insert(
        "PATH".to_string(),
        empty_path.path().to_string_lossy().into_owned(),
    );
    let config = McpServerConfig::new("needs-node", "waw-missing-node-runtime").with_env(env);

    let error = McpConnection::connect(config, options(1_000))
        .await
        .err()
        .expect("connect must fail");
    assert!(
        matches!(error, McpError::Spawn { .. }),
        "unexpected: {error:?}"
    );
    let text = error.to_string();
    assert!(text.contains("needs-node"), "server name missing: {text}");
    assert!(
        text.contains("command not found: \"waw-missing-node-runtime\""),
        "command missing: {text}"
    );
    assert!(text.contains("PATH"), "remedy missing: {text}");
}

#[tokio::test]
async fn missing_executable_path_is_reported() {
    let config = McpServerConfig::new("ghost", "/definitely/missing/node");
    let error = McpConnection::connect(config, options(1_000))
        .await
        .err()
        .expect("connect must fail");
    assert!(matches!(error, McpError::Spawn { .. }));
    assert!(
        error.to_string().contains("/definitely/missing/node"),
        "unexpected: {error}"
    );
}

#[tokio::test]
async fn request_timeout_is_bounded_and_matches_sdk_text() {
    let connection = McpConnection::connect(fake("silent-tools"), options(500))
        .await
        .expect("initialize is answered");
    let started = Instant::now();
    let error = connection.list_tools().await.expect_err("must time out");
    assert!(
        matches!(error, McpError::Timeout { .. }),
        "unexpected: {error:?}"
    );
    assert_eq!(error.to_string(), "MCP error -32001: Request timed out");
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "timeout was not bounded: {:?}",
        started.elapsed()
    );
    connection.shutdown().await.expect("shutdown");
}

#[tokio::test]
async fn crash_fails_pending_calls_with_connection_closed() {
    let connection = McpConnection::connect(fake("crash-on-tools-list"), options(5_000))
        .await
        .expect("initialize is answered");

    let error = connection.list_tools().await.expect_err("child dies");
    assert_eq!(error, McpError::ConnectionClosed);
    assert_eq!(error.to_string(), "MCP error -32000: Connection closed");
    assert!(connection.is_closed());

    connection.shutdown().await.expect("shutdown after crash");
    let exit = connection.exit_info().expect("exit recorded");
    assert_eq!(exit.code, Some(17));
    assert!(!exit.success);
}

#[tokio::test]
async fn clean_shutdown_exits_the_child() {
    let connection = McpConnection::connect(fake("normal"), options(5_000))
        .await
        .expect("connect");
    connection.shutdown().await.expect("clean shutdown");
    assert!(connection.is_closed());
    let exit = connection.exit_info().expect("exit recorded");
    assert!(exit.success, "unexpected exit: {exit:?}");
    assert_eq!(exit.code, Some(0));
    // Idempotent: a second shutdown is a no-op, not an error.
    connection.shutdown().await.expect("second shutdown");
}

struct StubClient;

impl McpClient for StubClient {
    fn server_name(&self) -> &str {
        "stub"
    }

    fn list_tools(&self) -> waw_plugins::mcp::BoxFuture<'_, Result<Vec<McpTool>, McpError>> {
        Box::pin(async {
            Ok(vec![McpTool {
                name: "stub::echo".into(),
                description: None,
                input_schema: json!({ "type": "object", "properties": {} }),
            }])
        })
    }

    fn call_tool<'a>(
        &'a self,
        name: &'a str,
        arguments: Value,
    ) -> waw_plugins::mcp::BoxFuture<'a, Result<CallToolResult, McpError>> {
        Box::pin(async move {
            Ok(CallToolResult {
                content: vec![ToolContent::Text {
                    text: format!("{name}:{arguments}"),
                }],
                is_error: None,
                hooks: None,
            })
        })
    }

    fn close(&self) -> waw_plugins::mcp::BoxFuture<'_, Result<(), McpError>> {
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn mcp_client_port_is_object_safe() {
    let client: Box<dyn McpClient> = Box::new(StubClient);
    assert_eq!(client.server_name(), "stub");
    let tools = client.list_tools().await.expect("stub tools");
    assert_eq!(tools[0].name, "stub::echo");
    let result = client
        .call_tool("echo", json!({ "x": 1 }))
        .await
        .expect("call");
    assert_eq!(
        result.content,
        vec![ToolContent::Text {
            text: "echo:{\"x\":1}".into()
        }]
    );
    client.close().await.expect("close");
}
