//! MCP wire shapes: JSON-RPC 2.0 over newline-delimited stdio.
//!
//! Matches the TypeScript SDK (`@modelcontextprotocol/sdk` 1.30):
//! `initialize` is sent with [`LATEST_PROTOCOL_VERSION`], client info
//! `webui-agent` / `1.0.0`, and an empty capability set; the client then sends
//! `notifications/initialized`; messages are one JSON object per line and the
//! default read buffer is 10 MiB.
//!
//! `tools/list` results are kept as [`McpTool`] with the raw `inputSchema`;
//! [`McpTool::to_definition`] is the explicit conversion into the frozen
//! `@waw/shared-types` shape (`waw-contracts::ToolDefinition`), so a schema
//! this crate cannot represent fails loudly instead of being silently
//! rewritten. `tools/call` results are normalized the same way the Node hub
//! does: text blocks pass through, every other block becomes JSON text.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use waw_contracts::tools::{
    CallToolResult, ToolContent, ToolDefinition, ToolInputSchema, ToolSource,
};

use super::error::McpError;

/// MCP client name sent in `initialize` (`new Client({ name: 'webui-agent' })`).
pub const CLIENT_NAME: &str = "webui-agent";

/// MCP client version sent in `initialize`.
pub const CLIENT_VERSION: &str = "1.0.0";

/// Protocol version requested by the reference client (SDK 1.30).
pub const LATEST_PROTOCOL_VERSION: &str = "2025-11-25";

/// Default stdio read-buffer ceiling (`STDIO_DEFAULT_MAX_BUFFER_SIZE`).
pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 10 * 1024 * 1024;

pub(crate) const INITIALIZE_METHOD: &str = "initialize";
pub(crate) const INITIALIZED_NOTIFICATION: &str = "notifications/initialized";
pub(crate) const LIST_TOOLS_METHOD: &str = "tools/list";
pub(crate) const CALL_TOOL_METHOD: &str = "tools/call";
pub(crate) const METHOD_NOT_FOUND: i64 = -32601;

/// One tool as the server advertises it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpTool {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Full JSON Schema, kept whole until the definition is requested.
    #[serde(default)]
    pub input_schema: Value,
}

impl McpTool {
    /// Convert into the frozen tool definition, enriching it with the plugin
    /// identity like the Node `registerTo`.
    ///
    /// A missing schema falls back to `{type: 'object', properties: {}}` (the
    /// TUI client's fallback); a schema that is present but not an object
    /// schema is an error, never a silent rewrite.
    pub fn to_definition(
        &self,
        plugin_id: &str,
        plugin_name: &str,
    ) -> Result<ToolDefinition, McpError> {
        let schema = if self.input_schema.is_null() {
            default_object_schema()
        } else {
            self.input_schema.clone()
        };
        let input_schema: ToolInputSchema = serde_json::from_value(schema).map_err(|error| {
            McpError::protocol(format!(
                "tool \"{}\" has an unsupported inputSchema: {error}",
                self.name
            ))
        })?;
        Ok(ToolDefinition {
            name: self.name.clone(),
            description: self.description.clone(),
            input_schema,
            source: Some(ToolSource::Mcp),
            plugin_id: Some(plugin_id.to_string()),
            plugin_name: Some(plugin_name.to_string()),
            category: None,
            usage: None,
            scope: None,
            remote_handler: None,
        })
    }
}

/// `initialize` result fields the hub may display.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitializeOutcome {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_info: Option<ServerInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Value>,
}

/// `serverInfo` returned by the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// One incoming JSON-RPC line, classified just enough to settle requests.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Incoming {
    /// A response to a request this client sent.
    Response {
        id: u64,
        outcome: Result<Value, RpcFailure>,
    },
    /// A server-to-client request; the client answers `-32601`.
    ServerRequest { id: Value, method: String },
    /// Notifications and unknown-but-valid JSON are ignored.
    Ignored,
}

/// A JSON-RPC error object.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RpcFailure {
    pub code: i64,
    pub message: String,
}

/// Build a request object.
pub(crate) fn request_message(id: u64, method: &str, params: Option<Value>) -> Value {
    let mut object = Map::new();
    object.insert("jsonrpc".into(), json!("2.0"));
    object.insert("id".into(), json!(id));
    object.insert("method".into(), json!(method));
    if let Some(params) = params {
        object.insert("params".into(), params);
    }
    Value::Object(object)
}

/// Build a notification object (no id, never answered).
pub(crate) fn notification_message(method: &str, params: Option<Value>) -> Value {
    let mut object = Map::new();
    object.insert("jsonrpc".into(), json!("2.0"));
    object.insert("method".into(), json!(method));
    if let Some(params) = params {
        object.insert("params".into(), params);
    }
    Value::Object(object)
}

/// Build a JSON-RPC error response for a server request.
pub(crate) fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message }
    })
}

/// The `initialize` params sent by the reference client.
pub(crate) fn initialize_params() -> Value {
    json!({
        "protocolVersion": LATEST_PROTOCOL_VERSION,
        "capabilities": {},
        "clientInfo": { "name": CLIENT_NAME, "version": CLIENT_VERSION }
    })
}

/// Classify one line. Invalid JSON is an error that closes the connection;
/// valid JSON that is not a JSON-RPC object is tolerated as [`Incoming::Ignored`].
pub(crate) fn parse_incoming(line: &[u8]) -> Result<Incoming, String> {
    let value: Value = serde_json::from_slice(line)
        .map_err(|error| format!("invalid JSON-RPC message: {error}"))?;
    let Some(object) = value.as_object() else {
        return Err("expected a JSON-RPC object".to_string());
    };
    if let Some(id) = object.get("id").and_then(Value::as_u64) {
        if let Some(error) = object.get("error") {
            return Ok(Incoming::Response {
                id,
                outcome: Err(RpcFailure {
                    code: error.get("code").and_then(Value::as_i64).unwrap_or(0),
                    message: error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                }),
            });
        }
        if let Some(result) = object.get("result") {
            return Ok(Incoming::Response {
                id,
                outcome: Ok(result.clone()),
            });
        }
    }
    if let Some(method) = object.get("method").and_then(Value::as_str) {
        return Ok(match object.get("id") {
            Some(id) if !id.is_null() => Incoming::ServerRequest {
                id: id.clone(),
                method: method.to_string(),
            },
            _ => Incoming::Ignored,
        });
    }
    Ok(Incoming::Ignored)
}

/// Parse a `tools/list` result.
pub(crate) fn parse_tool_list(value: Value) -> Result<Vec<McpTool>, McpError> {
    #[derive(Deserialize)]
    struct ListToolsResult {
        #[serde(default)]
        tools: Vec<McpTool>,
    }
    serde_json::from_value::<ListToolsResult>(value)
        .map(|result| result.tools)
        .map_err(|error| {
            McpError::protocol(format!("tools/list returned an invalid result: {error}"))
        })
}

/// Normalize a `tools/call` result into the frozen `CallToolResult` shape.
///
/// Text blocks pass through; anything else (image, resource, audio) is kept
/// as serialized JSON text so a result is never silently empty. `isError`
/// stays absent when the server omitted it, like the Node object spread.
pub(crate) fn parse_call_result(value: Value) -> Result<CallToolResult, McpError> {
    let Some(object) = value.as_object() else {
        return Err(McpError::protocol(
            "tools/call returned a non-object result",
        ));
    };
    let content = match object.get("content") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.iter().map(content_block).collect(),
        Some(_) => {
            return Err(McpError::protocol(
                "tools/call returned a non-array content",
            ))
        }
    };
    Ok(CallToolResult {
        content,
        is_error: object.get("isError").and_then(Value::as_bool),
        hooks: None,
    })
}

/// Parse an `initialize` result.
pub(crate) fn parse_initialize(value: Value) -> Result<InitializeOutcome, McpError> {
    serde_json::from_value(value).map_err(|error| {
        McpError::protocol(format!("initialize returned an invalid result: {error}"))
    })
}

fn content_block(block: &Value) -> ToolContent {
    let is_text = block.get("type").and_then(Value::as_str) == Some("text")
        && block.get("text").and_then(Value::as_str).is_some();
    if is_text {
        return ToolContent::Text {
            text: block["text"].as_str().unwrap_or_default().to_string(),
        };
    }
    ToolContent::Text {
        text: serde_json::to_string(block).unwrap_or_else(|_| "null".to_string()),
    }
}

fn default_object_schema() -> Value {
    json!({ "type": "object", "properties": {} })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_and_notification_shapes_are_json_rpc_2() {
        let request = request_message(7, "tools/list", Some(json!({})));
        assert_eq!(request["jsonrpc"], "2.0");
        assert_eq!(request["id"], 7);
        assert_eq!(request["method"], "tools/list");
        assert_eq!(request["params"], json!({}));

        let notification = notification_message(INITIALIZED_NOTIFICATION, None);
        assert_eq!(notification["jsonrpc"], "2.0");
        assert!(notification.get("id").is_none());
    }

    #[test]
    fn initialize_params_match_the_reference_client() {
        let params = initialize_params();
        assert_eq!(params["protocolVersion"], LATEST_PROTOCOL_VERSION);
        assert_eq!(params["clientInfo"]["name"], "webui-agent");
        assert_eq!(params["capabilities"], json!({}));
    }

    #[test]
    fn incoming_responses_and_requests_are_classified() {
        let response =
            parse_incoming(br#"{"jsonrpc":"2.0","id":3,"result":{"tools":[]}}"#).unwrap();
        assert_eq!(
            response,
            Incoming::Response {
                id: 3,
                outcome: Ok(json!({"tools": []}))
            }
        );

        let failure = parse_incoming(
            br#"{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found"}}"#,
        )
        .unwrap();
        assert_eq!(
            failure,
            Incoming::Response {
                id: 4,
                outcome: Err(RpcFailure {
                    code: -32601,
                    message: "Method not found".into()
                })
            }
        );

        let request =
            parse_incoming(br#"{"jsonrpc":"2.0","id":"srv-1","method":"sampling/createMessage"}"#)
                .unwrap();
        assert!(matches!(request, Incoming::ServerRequest { .. }));

        assert_eq!(
            parse_incoming(br#"{"jsonrpc":"2.0","method":"notifications/message"}"#).unwrap(),
            Incoming::Ignored
        );
        assert_eq!(
            parse_incoming(br#"{"weird":true}"#).unwrap(),
            Incoming::Ignored
        );
        assert!(parse_incoming(b"{not json").is_err());
        assert!(parse_incoming(br#"[1,2]"#).is_err());
    }

    #[test]
    fn tool_list_keeps_raw_schemas_and_converts_on_request() {
        let tools = parse_tool_list(json!({
            "tools": [{
                "name": "echo",
                "description": "Echo",
                "inputSchema": {
                    "type": "object",
                    "properties": {"message": {"type": "string"}},
                    "required": ["message"],
                    "$schema": "https://json-schema.org/draft/2020-12/schema"
                }
            }]
        }))
        .unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].name, "echo");
        assert_eq!(
            tools[0].input_schema["$schema"],
            "https://json-schema.org/draft/2020-12/schema"
        );

        let definition = tools[0].to_definition("p1", "Plugin One").unwrap();
        assert_eq!(definition.name, "echo");
        assert_eq!(definition.source, Some(ToolSource::Mcp));
        assert_eq!(definition.plugin_id.as_deref(), Some("p1"));
        assert_eq!(definition.plugin_name.as_deref(), Some("Plugin One"));
        assert_eq!(
            definition.input_schema.properties.unwrap()["message"]["type"],
            "string"
        );
    }

    #[test]
    fn missing_schema_uses_the_default_and_bad_schemas_fail_loudly() {
        let tool = McpTool {
            name: "echo".into(),
            description: None,
            input_schema: Value::Null,
        };
        let definition = tool.to_definition("p", "P").unwrap();
        assert!(definition.input_schema.properties.is_some());

        let bad = McpTool {
            name: "bad".into(),
            description: None,
            input_schema: json!("nope"),
        };
        let error = bad.to_definition("p", "P").unwrap_err();
        assert!(error.to_string().contains("unsupported inputSchema"));
    }

    #[test]
    fn call_results_are_normalized_to_text_blocks() {
        let result = parse_call_result(json!({
            "content": [
                {"type": "text", "text": "hello"},
                {"type": "image", "data": "AAAA", "mimeType": "image/png"}
            ],
            "isError": false
        }))
        .unwrap();
        assert_eq!(result.content.len(), 2);
        assert_eq!(
            result.content[0],
            ToolContent::Text {
                text: "hello".into()
            }
        );
        let ToolContent::Text { text } = &result.content[1] else {
            panic!("expected text");
        };
        assert!(text.contains("\"type\":\"image\""), "unexpected: {text}");
        assert_eq!(result.is_error, Some(false));

        let empty = parse_call_result(json!({})).unwrap();
        assert!(empty.content.is_empty());
        assert_eq!(empty.is_error, None);
    }

    #[test]
    fn malformed_call_results_are_protocol_errors() {
        assert!(parse_call_result(Value::Null).is_err());
        assert!(parse_call_result(json!({"content": "nope"})).is_err());
    }
}
