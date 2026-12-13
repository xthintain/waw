//! Anthropic Messages streaming integration tests against a fake SSE server.
//! The server writes scripted bytes over loopback TCP; no provider is called.

mod common;

use std::time::Duration;

use common::{FakeResponse, FakeServer};
use futures_util::StreamExt;
use serde_json::json;
use waw_contracts::llm::{LlmAuthStrategy, LlmMessage, LlmUserContent, LlmWireFormat};
use waw_llm::{
    ErrorKind, Finish, FinishEnd, LlmRequest, LlmStream, OpenAiTool, Provider, ProviderProfile,
    ProviderRegistry, StreamItem,
};

const KEY: &str = "sk-ant-test-not-a-real-key";

fn profile(base_url: &str) -> ProviderProfile {
    ProviderProfile::new(
        "anthropic",
        "Anthropic",
        base_url,
        "claude-test",
        LlmWireFormat::AnthropicMessages,
        LlmAuthStrategy::Anthropic,
    )
    .with_api_key(KEY)
}

fn provider(base_url: &str) -> Box<dyn Provider> {
    ProviderRegistry::with_reqwest()
        .expect("reqwest transport")
        .provider_for(profile(base_url))
        .expect("anthropic provider")
}

fn request() -> LlmRequest {
    LlmRequest {
        messages: vec![LlmMessage::User {
            content: LlmUserContent::Text("hi".into()),
        }],
        tools: vec![OpenAiTool::new(
            "shell::exec",
            json!({
                "type": "object",
                "properties": {"command": {"type": "string"}},
                "required": ["command"]
            }),
        )],
        ..LlmRequest::default()
    }
}

fn event(name: &str, data: serde_json::Value) -> String {
    format!("event: {name}\ndata: {data}\n\n")
}

/// Thinking, text, a tool call whose JSON arrives in two deltas, split usage
/// and `message_stop`.
fn stream_body() -> String {
    [
        event(
            "message_start",
            json!({
                "type": "message_start",
                "message": {"usage": {
                    "input_tokens": 100,
                    "cache_read_input_tokens": 10,
                    "output_tokens": 1
                }}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "thinking_delta", "thinking": "pondering"}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "hi "}
            }),
        ),
        event(
            "content_block_start",
            json!({
                "type": "content_block_start",
                "index": 1,
                "content_block": {
                    "type": "tool_use",
                    "id": "toolu_1",
                    "name": "shell-exec",
                    "input": {}
                }
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 1,
                "delta": {"type": "input_json_delta", "partial_json": "{\"command\":"}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 1,
                "delta": {"type": "input_json_delta", "partial_json": "\"ls\"}"}
            }),
        ),
        event(
            "message_delta",
            json!({
                "type": "message_delta",
                "delta": {"stop_reason": "tool_use"},
                "usage": {"output_tokens": 42}
            }),
        ),
        event("message_stop", json!({"type": "message_stop"})),
    ]
    .concat()
}

fn expected_stream_items() -> Vec<StreamItem> {
    vec![
        StreamItem::thinking("pondering"),
        StreamItem::text("hi "),
        StreamItem::usage(Some(110), Some(42)),
        StreamItem::ToolCall {
            tool: "shell::exec".into(),
            args: json!({"command": "ls"}),
            call_id: "toolu_1".into(),
        },
        StreamItem::Finish(Finish::with_reason(
            FinishEnd::MessageStop,
            Some("tool_use".into()),
        )),
    ]
}

async fn collect_ok(stream: LlmStream) -> Vec<StreamItem> {
    stream
        .map(|item| item.expect("stream item"))
        .collect()
        .await
}

#[tokio::test]
async fn streams_thinking_text_usage_tool_call_and_message_stop() {
    let server = FakeServer::start(vec![FakeResponse::sse(stream_body())]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(collect_ok(stream).await, expected_stream_items());

    let recorded = server.requests();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].path(), "/v1/messages");
    assert_eq!(recorded[0].header("anthropic-version"), Some("2023-06-01"));
    assert_eq!(recorded[0].header("x-api-key"), Some(KEY));
    let body = recorded[0].body_json();
    assert_eq!(body["stream"], json!(true));
    assert_eq!(body["max_tokens"], json!(393_216));
    assert_eq!(body["messages"][0]["content"], json!("hi"));
    assert_eq!(body["tools"][0]["name"], json!("shell-exec"));
    assert_eq!(body["tools"][0]["strict"], json!(true));
}

#[tokio::test]
async fn chunk_boundaries_do_not_change_the_event_stream() {
    let server = FakeServer::start(vec![
        FakeResponse::sse(stream_body()).chunked(5, Duration::from_millis(1))
    ])
    .await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(collect_ok(stream).await, expected_stream_items());
}

#[tokio::test]
async fn eof_without_message_stop_emits_finish_then_usage() {
    let body = [
        event(
            "message_start",
            json!({
                "type": "message_start",
                "message": {"usage": {"input_tokens": 25, "output_tokens": 7}}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "bye"}
            }),
        ),
    ]
    .concat();
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::text("bye"),
            StreamItem::Finish(Finish::new(FinishEnd::Eof)),
            StreamItem::usage(Some(25), Some(7)),
        ]
    );
}

#[tokio::test]
async fn abort_emits_the_usage_already_accounted() {
    let body = [
        event(
            "message_start",
            json!({
                "type": "message_start",
                "message": {"usage": {"input_tokens": 25, "output_tokens": 7}}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "hi"}
            }),
        ),
    ]
    .concat();
    let server = FakeServer::start(vec![
        FakeResponse::sse(body).keep_open(Duration::from_secs(5))
    ])
    .await;
    let provider = provider(&server.base_url());

    let request = request();
    let cancel = request.cancel.clone();
    let mut stream = provider.stream(request).await.expect("response headers");

    assert_eq!(
        stream.next().await.expect("first item").expect("ok"),
        StreamItem::text("hi")
    );
    cancel.cancel();
    assert_eq!(
        stream.next().await.expect("usage after abort").expect("ok"),
        StreamItem::usage(Some(25), Some(7))
    );
    assert!(stream.next().await.is_none());
}

#[tokio::test]
async fn malformed_blocks_are_ignored_and_parsing_continues() {
    let body = [
        "event: content_block_delta\ndata: {not json\n\n".to_string(),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "text_delta", "text": "ok"}
            }),
        ),
        event("message_stop", json!({"type": "message_stop"})),
    ]
    .concat();
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::text("ok"),
            StreamItem::Finish(Finish::new(FinishEnd::MessageStop)),
        ]
    );
}

#[tokio::test]
async fn error_events_keep_the_node_message_and_retry_class() {
    let body = event(
        "error",
        json!({
            "type": "error",
            "error": {"type": "overloaded_error", "message": "Overloaded"}
        }),
    );
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    let results: Vec<_> = stream.collect().await;
    assert_eq!(results.len(), 1);
    let err = results[0].as_ref().expect_err("stream error").clone();
    assert_eq!(err.kind(), ErrorKind::Stream);
    assert_eq!(
        err.to_string(),
        "LLM stream error: Overloaded (overloaded_error)"
    );
    assert!(err.is_retryable());
}

#[tokio::test]
async fn http_error_text_matches_node_and_never_contains_the_key() {
    let server = FakeServer::start(vec![FakeResponse::error(401, "Unauthorized", "")]).await;
    let provider = provider(&server.base_url());

    let err = match provider.stream(request()).await {
        Ok(_) => panic!("expected an HTTP error"),
        Err(err) => err,
    };
    assert_eq!(err.to_string(), "Anthropic LLM failed: 401 Unauthorized");
    assert_eq!(err.kind(), ErrorKind::Http);
    assert_eq!(err.status(), Some(401));
    assert!(!err.is_retryable());
    assert!(!err.to_string().contains(KEY));
}

#[tokio::test]
async fn duplicate_tool_ids_stay_separate_by_block_index() {
    let body = [
        event(
            "content_block_start",
            json!({
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "tool_use", "id": "dup", "name": "alpha", "input": {}}
            }),
        ),
        event(
            "content_block_start",
            json!({
                "type": "content_block_start",
                "index": 1,
                "content_block": {"type": "tool_use", "id": "dup", "name": "beta", "input": {}}
            }),
        ),
        event("message_stop", json!({"type": "message_stop"})),
    ]
    .concat();
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::ToolCall {
                tool: "alpha".into(),
                args: json!({}),
                call_id: "dup".into(),
            },
            StreamItem::ToolCall {
                tool: "beta".into(),
                args: json!({}),
                call_id: "dup".into(),
            },
            StreamItem::Finish(Finish::new(FinishEnd::MessageStop)),
        ]
    );
}

#[tokio::test]
async fn incomplete_tool_arguments_are_dropped_and_named_on_finish() {
    let body = [
        event(
            "content_block_start",
            json!({
                "type": "content_block_start",
                "index": 0,
                "content_block": {"type": "tool_use", "id": "t1", "name": "shell-exec", "input": {}}
            }),
        ),
        event(
            "content_block_delta",
            json!({
                "type": "content_block_delta",
                "index": 0,
                "delta": {"type": "input_json_delta", "partial_json": "{\"command\":"}
            }),
        ),
        event(
            "message_delta",
            json!({"type": "message_delta", "delta": {"stop_reason": "tool_use"}}),
        ),
        event("message_stop", json!({"type": "message_stop"})),
    ]
    .concat();
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider.stream(request()).await.expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![StreamItem::Finish(
            Finish::with_reason(FinishEnd::MessageStop, Some("incomplete_tool_call".into()))
                .with_incomplete(Some("shell::exec".into()))
        )]
    );
}
