//! Opt-in smoke test against the real `native/waw-tools` sidecar.
//!
//! Run with:
//! `WAW_TOOLS_BIN=$PWD/native/waw-tools/dist/waw-tools cargo test -p waw-runtime --test sidecar_smoke -- --ignored`

use std::path::PathBuf;
use std::time::Duration;

use waw_agent::{Cancellation, ToolCall, ToolCallContext, ToolExecutor};
use waw_contracts::tools::{ToolDefinition, ToolInputSchema, ToolSchemaType};
use waw_runtime::WawToolsExecutor;
use waw_tools_host::WawToolsHost;

fn echo_definition() -> ToolDefinition {
    ToolDefinition {
        name: "misc::echo".to_owned(),
        description: Some("Echo text".to_owned()),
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

#[tokio::test]
#[ignore = "requires native/waw-tools/dist/waw-tools"]
async fn hello_reports_the_sidecar_surface_and_echo_roundtrips() {
    let binary = std::env::var("WAW_TOOLS_BIN")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("native/waw-tools/dist/waw-tools"));
    let host = WawToolsHost::new(Some(binary));
    let snapshot = host.hello(Duration::from_secs(10)).await.expect("hello");
    assert_eq!(snapshot.tool_count(), 39, "frozen sidecar surface");
    assert!(snapshot.tools.iter().any(|name| name == "misc::echo"));

    let executor = WawToolsExecutor::new(
        host,
        vec![echo_definition()],
        std::env::current_dir().expect("cwd"),
    )
    .with_executable_filter(snapshot.tools);
    let result = executor
        .call(
            ToolCall {
                call_id: "smoke-1".to_owned(),
                tool: "misc::echo".to_owned(),
                args: serde_json::json!({"text": "sidecar hello"}),
                context: ToolCallContext {
                    user_id: "smoke".to_owned(),
                    session_id: "smoke".to_owned(),
                    request_id: "smoke".to_owned(),
                    primary_root: Some(
                        std::env::current_dir()
                            .expect("cwd")
                            .to_string_lossy()
                            .into_owned(),
                    ),
                    ..ToolCallContext::default()
                },
            },
            Cancellation::new(),
        )
        .await
        .expect("echo");
    assert!(!result.is_error.unwrap_or(false));
    assert!(serde_json::to_string(&result.content)
        .expect("json")
        .contains("sidecar hello"));
}
