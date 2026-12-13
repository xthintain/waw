//! `ToolExecutor` adapter for the `native/waw-tools` sidecar.
//!
//! This adapter deliberately advertises only the definitions the caller gives
//! it. In production the host filters the frozen 121-entry catalogue down to
//! the sidecar's executable surface (the 39 names returned by `hello`); tools
//! that still live in TypeScript stay behind the Node executor. Approvals,
//! deny-lists, and path policy are not implemented here — they belong to the
//! policy layer above the executor (PLAN.md §1.1).

use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::Value;
use waw_agent::{BoxFuture, Cancellation, ToolCall, ToolError, ToolExecutor};
use waw_contracts::tools::{CallToolResult, ToolCatalogFixture, ToolDefinition, ToolInputSchema};
use waw_tools_host::{CallOptions, CancellationToken, WawToolsHost};

/// Build the model-facing definitions for a sidecar execution surface from the
/// frozen 121-entry catalogue. `executable` is normally `hello.tools`; the
/// result stays in catalogue order and keeps every schema field verbatim.
pub fn definitions_from_catalog(
    fixture: &ToolCatalogFixture,
    executable: impl IntoIterator<Item = String>,
) -> Result<Vec<ToolDefinition>, ToolError> {
    let executable: HashSet<String> = executable.into_iter().collect();
    fixture
        .tools
        .iter()
        .filter(|row| executable.contains(&row.name))
        .map(|row| {
            let input_schema: ToolInputSchema = serde_json::from_value(row.input_schema.clone())
                .map_err(|error| {
                    ToolError::new(format!(
                        "catalogue row {} has an invalid inputSchema: {error}",
                        row.name
                    ))
                })?;
            Ok(ToolDefinition {
                name: row.name.clone(),
                description: row.description.clone(),
                input_schema,
                source: row.source,
                plugin_id: None,
                plugin_name: None,
                category: row.category.clone(),
                usage: row.usage.clone(),
                scope: row.scope,
                remote_handler: None,
            })
        })
        .collect()
}

/// Adapter from the agent's `ToolExecutor` port to one sidecar host.
#[derive(Clone)]
pub struct WawToolsExecutor {
    host: WawToolsHost,
    definitions: Vec<ToolDefinition>,
    executable: Option<HashSet<String>>,
    default_workspace: PathBuf,
    timeout: Duration,
}

impl WawToolsExecutor {
    /// Build with the model-facing definitions this executor may advertise.
    pub fn new(
        host: WawToolsHost,
        definitions: Vec<ToolDefinition>,
        default_workspace: impl Into<PathBuf>,
    ) -> Self {
        Self {
            host,
            definitions,
            executable: None,
            default_workspace: default_workspace.into(),
            timeout: waw_tools_host::DEFAULT_TIMEOUT,
        }
    }

    /// Restrict calls to a concrete executable surface (usually `hello.tools`).
    /// Definitions are not filtered here; callers should pass only the matching
    /// definitions to [`Self::new`].
    pub fn with_executable_filter(mut self, names: impl IntoIterator<Item = String>) -> Self {
        self.executable = Some(names.into_iter().collect());
        self
    }

    /// Override the sidecar call timeout.
    pub fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    /// The underlying host, for `hello` / diagnostics.
    pub fn host(&self) -> &WawToolsHost {
        &self.host
    }

    fn workspace_for(&self, call: &ToolCall) -> PathBuf {
        call.context
            .primary_root
            .as_deref()
            .filter(|root| !root.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| self.default_workspace.clone())
    }
}

impl ToolExecutor for WawToolsExecutor {
    fn definitions(&self) -> Vec<ToolDefinition> {
        self.definitions.clone()
    }

    fn call(
        &self,
        call: ToolCall,
        cancel: Cancellation,
    ) -> BoxFuture<'static, Result<CallToolResult, ToolError>> {
        if let Some(executable) = &self.executable {
            if !executable.contains(&call.tool) {
                return Box::pin(async move {
                    Err(ToolError::new(format!(
                        "tool {} is not available in the native sidecar",
                        call.tool
                    )))
                });
            }
        }

        let host = self.host.clone();
        let workspace = self.workspace_for(&call);
        let session_id = call.context.session_id.clone();
        let tool = call.tool.clone();
        let args = call.args.clone();
        let timeout = self.timeout;

        Box::pin(async move {
            let mut options = CallOptions::new(workspace).with_timeout(timeout);
            if !session_id.is_empty() {
                options = options.with_session(session_id);
            }
            let token = CancellationToken::new();
            if cancel.is_cancelled() {
                token.cancel();
            }
            let bridge = CancelBridge::new(cancel, token.clone());
            options = options.with_cancel(token);
            let result = host.call(&tool, args, options).await;
            bridge.stop();
            result.map_err(|error| ToolError::new(error.to_string()))
        })
    }
}

/// Bridge a core `Cancellation` onto the sidecar's token. The sidecar token has
/// no callback API, so poll at a short interval; the bridge is aborted as soon
/// as the call settles.
struct CancelBridge {
    handle: Option<tokio::task::JoinHandle<()>>,
}

impl CancelBridge {
    fn new(cancel: Cancellation, token: CancellationToken) -> Self {
        if cancel.is_cancelled() {
            token.cancel();
            return Self { handle: None };
        }
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return Self { handle: None };
        };
        let handle = handle.spawn(async move {
            loop {
                if cancel.is_cancelled() {
                    token.cancel();
                    return;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        });
        Self {
            handle: Some(handle),
        }
    }

    fn stop(&self) {
        if let Some(handle) = &self.handle {
            handle.abort();
        }
    }
}

impl Drop for CancelBridge {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Convert a raw result value into the frozen result shape. Kept public for
/// callers that decode a sidecar response themselves.
pub fn decode_result(value: Value) -> Result<CallToolResult, ToolError> {
    serde_json::from_value(value)
        .map_err(|error| ToolError::new(format!("invalid tool result: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use waw_agent::ToolCallContext;
    use waw_contracts::tools::{ToolCatalogRow, ToolInputSchema, ToolSchemaType};

    fn definition(name: &str) -> ToolDefinition {
        ToolDefinition {
            name: name.to_owned(),
            description: Some(format!("{name} description")),
            input_schema: ToolInputSchema {
                schema_type: ToolSchemaType::Object,
                properties: None,
                required: None,
                additional_properties: None,
            },
            source: None,
            plugin_id: None,
            plugin_name: None,
            category: None,
            usage: None,
            scope: None,
            remote_handler: None,
        }
    }

    fn call(tool: &str) -> ToolCall {
        ToolCall {
            call_id: "c1".to_owned(),
            tool: tool.to_owned(),
            args: serde_json::json!({}),
            context: ToolCallContext {
                user_id: "u1".to_owned(),
                session_id: "s1".to_owned(),
                request_id: "r1".to_owned(),
                primary_root: Some("/tmp".to_owned()),
                ..ToolCallContext::default()
            },
        }
    }

    #[test]
    fn definitions_are_the_injected_model_surface() {
        let executor = WawToolsExecutor::new(
            WawToolsHost::new(None),
            vec![definition("fs::read_file")],
            "/tmp",
        );
        assert_eq!(executor.definitions()[0].name, "fs::read_file");
    }

    #[tokio::test]
    async fn filtered_tool_fails_before_spawning_the_sidecar() {
        let executor = WawToolsExecutor::new(
            WawToolsHost::new(None),
            vec![definition("fs::read_file")],
            "/tmp",
        )
        .with_executable_filter(["misc::echo".to_owned()]);
        let error = executor
            .call(call("fs::read_file"), Cancellation::new())
            .await
            .expect_err("filtered tool must fail");
        assert!(error
            .message
            .contains("not available in the native sidecar"));
    }

    #[test]
    fn catalog_filter_keeps_schema_and_display_fields() {
        let fixture = ToolCatalogFixture {
            schema: "waw-tool-catalog/1".to_owned(),
            count: 2,
            order: "name-asc-code-unit".to_owned(),
            tools: vec![
                ToolCatalogRow {
                    name: "misc::echo".to_owned(),
                    description: Some("Echo text".to_owned()),
                    usage: Some("misc::echo".to_owned()),
                    input_schema: serde_json::json!({
                        "type": "object",
                        "properties": {"text": {"type": "string"}},
                        "required": ["text"]
                    }),
                    source: None,
                    scope: None,
                    category: Some("misc".to_owned()),
                },
                ToolCatalogRow {
                    name: "code::map".to_owned(),
                    description: Some("TS only".to_owned()),
                    usage: None,
                    input_schema: serde_json::json!({"type": "object"}),
                    source: None,
                    scope: None,
                    category: Some("code".to_owned()),
                },
            ],
        };
        let definitions =
            definitions_from_catalog(&fixture, ["misc::echo".to_owned()]).expect("catalog");
        assert_eq!(definitions.len(), 1);
        assert_eq!(definitions[0].name, "misc::echo");
        assert_eq!(definitions[0].description.as_deref(), Some("Echo text"));
        assert_eq!(
            definitions[0].input_schema.required.as_deref(),
            Some(["text".to_owned()].as_slice())
        );
    }
}
