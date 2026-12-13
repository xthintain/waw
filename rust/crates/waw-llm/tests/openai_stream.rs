//! OpenAI Chat Completions streaming integration tests against a fake SSE
//! server. Every chunk is written by the test server over loopback TCP; no
//! provider or external network is contacted.

mod common;

use std::time::Duration;

use common::{FakeResponse, FakeServer};
use futures_util::StreamExt;
use serde_json::json;
use waw_contracts::llm::{LlmAuthStrategy, LlmMessage, LlmUserContent, LlmWireFormat};
use waw_llm::{
    ErrorKind, Finish, FinishEnd, LlmRequest, LlmStream, Provider, ProviderProfile,
    ProviderRegistry, StreamItem,
};

const KEY: &str = "sk-test-not-a-real-key";

fn profile(base_url: &str) -> ProviderProfile {
    ProviderProfile::new(
        "openai",
        "OpenAI",
        base_url,
        "gpt-test",
        LlmWireFormat::OpenaiChat,
        LlmAuthStrategy::Bearer,
    )
    .with_api_key(KEY)
}

fn provider(base_url: &str) -> Box<dyn Provider> {
    ProviderRegistry::with_reqwest()
        .expect("reqwest transport")
        .provider_for(profile(base_url))
        .expect("openai chat provider")
}

fn request(stream_content: bool) -> LlmRequest {
    LlmRequest {
        messages: vec![LlmMessage::User {
            content: LlmUserContent::Text("hi".into()),
        }],
        stream_content,
        ..LlmRequest::default()
    }
}

fn sse_event(value: serde_json::Value) -> String {
    format!("data: {value}\n\n")
}

/// Reasoning, held content flushed by a tool round, a delta-split tool call,
/// usage and `[DONE]`.
fn stream_body() -> String {
    let mut body = String::new();
    for event in [
        json!({"choices": [{"delta": {"reasoning_content": "plan "}}]}),
        json!({"choices": [{"delta": {"content": "hello "}}]}),
        json!({"choices": [{"delta": {"content": "world"}}]}),
        json!({"choices": [{"delta": {"tool_calls": [{
            "index": 0,
            "id": "call_1",
            "function": {"name": "shell::exec", "arguments": "{\"comm"}
        }]}}]}),
        json!({"choices": [{"delta": {"tool_calls": [{
            "index": 0,
            "function": {"arguments": "and\":\"ls\"}"}
        }]}}]}),
        json!({"choices": [{"delta": {}, "finish_reason": "tool_calls"}]}),
        json!({"choices": [], "usage": {"prompt_tokens": 10, "completion_tokens": 5}}),
    ] {
        body.push_str(&sse_event(event));
    }
    body.push_str("data: [DONE]\n\n");
    body
}

fn expected_stream_items() -> Vec<StreamItem> {
    vec![
        StreamItem::thinking("plan "),
        StreamItem::thinking("hello world"),
        StreamItem::usage(Some(10), Some(5)),
        StreamItem::ToolCall {
            tool: "shell::exec".into(),
            args: json!({"command": "ls"}),
            call_id: "call_1".into(),
        },
        StreamItem::Finish(Finish::with_reason(
            FinishEnd::Done,
            Some("tool_calls".into()),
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
async fn streams_thinking_text_usage_tool_call_and_done() {
    let server = FakeServer::start(vec![FakeResponse::sse(stream_body())]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(false))
        .await
        .expect("response headers");
    let items = collect_ok(stream).await;
    assert_eq!(items, expected_stream_items());

    let recorded = server.requests();
    assert_eq!(recorded.len(), 1);
    assert_eq!(recorded[0].path(), "/v1/chat/completions");
    let expected_auth = format!("Bearer {KEY}");
    assert_eq!(
        recorded[0].header("authorization"),
        Some(expected_auth.as_str())
    );
    let body = recorded[0].body_json();
    assert_eq!(body["stream"], json!(true));
    assert_eq!(body["stream_options"], json!({"include_usage": true}));
    assert_eq!(body["messages"][0]["content"], json!("hi"));
}

#[tokio::test]
async fn chunk_boundaries_split_multibyte_text_losslessly() {
    let mut body = sse_event(json!({"choices": [{"delta": {"content": "你好"}}]}));
    body.push_str(&sse_event(
        json!({"choices": [{"delta": {"content": "🙂"}}]}),
    ));
    body.push_str("data: [DONE]\n\n");

    // One byte per write: every SSE line and every UTF-8 character crosses a
    // network chunk boundary.
    let server = FakeServer::start(vec![
        FakeResponse::sse(body).chunked(1, Duration::from_millis(1))
    ])
    .await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(true))
        .await
        .expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::text("你好"),
            StreamItem::text("🙂"),
            StreamItem::Finish(Finish::new(FinishEnd::Done)),
        ]
    );
}

#[tokio::test]
async fn malformed_json_frames_are_ignored_without_losing_later_events() {
    let body = "data: definitely not json\n\n\
                data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n\
                data: [DONE]\n\n";
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(false))
        .await
        .expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::text("ok"),
            StreamItem::Finish(Finish::new(FinishEnd::Done)),
        ]
    );
}

#[tokio::test]
async fn eof_without_done_keeps_the_last_stop_reason() {
    let body = sse_event(json!({
        "choices": [{"delta": {"content": "bye"}, "finish_reason": "stop"}]
    }));
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(true))
        .await
        .expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::text("bye"),
            StreamItem::Finish(Finish::with_reason(FinishEnd::Eof, Some("stop".into()))),
        ]
    );
}

#[tokio::test]
async fn duplicate_tool_call_ids_stay_separate_by_index() {
    let mut body = sse_event(json!({"choices": [{"delta": {"tool_calls": [
        {"index": 0, "id": "same", "function": {"name": "alpha", "arguments": "{}"}},
        {"index": 1, "id": "same", "function": {"name": "beta", "arguments": "{}"}}
    ]}}]}));
    body.push_str("data: [DONE]\n\n");

    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(false))
        .await
        .expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::ToolCall {
                tool: "alpha".into(),
                args: json!({}),
                call_id: "same".into(),
            },
            StreamItem::ToolCall {
                tool: "beta".into(),
                args: json!({}),
                call_id: "same".into(),
            },
            StreamItem::Finish(Finish::new(FinishEnd::Done)),
        ]
    );
}

fn truncated_body() -> String {
    let mut body = sse_event(json!({"choices": [{"delta": {"tool_calls": [{
        "index": 0,
        "id": "call_1",
        "function": {"name": "shell::exec", "arguments": "{\"command\":\"ls /home/us"}
    }]}}]}));
    body.push_str("data: [DONE]\n\n");
    body
}

#[tokio::test]
async fn truncated_arguments_are_dropped_and_named_on_finish() {
    let server = FakeServer::start(vec![FakeResponse::sse(truncated_body())]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(false))
        .await
        .expect("response headers");
    assert_eq!(
        collect_ok(stream).await,
        vec![StreamItem::Finish(
            Finish::with_reason(FinishEnd::Done, Some("incomplete_tool_call".into()))
                .with_incomplete(Some("shell::exec".into()))
        )]
    );
}

#[tokio::test]
async fn truncated_arguments_are_closed_when_the_tool_allows_repair() {
    let server = FakeServer::start(vec![FakeResponse::sse(truncated_body())]).await;
    let provider = provider(&server.base_url());

    let mut request = request(false);
    request.repair_truncated_tool_args = Some(Box::new(|name: &str| name == "shell::exec"));
    let stream = provider.stream(request).await.expect("response headers");

    assert_eq!(
        collect_ok(stream).await,
        vec![
            StreamItem::ToolCall {
                tool: "shell::exec".into(),
                args: json!({"command": "ls /home/us"}),
                call_id: "call_1".into(),
            },
            StreamItem::Finish(Finish::new(FinishEnd::Done)),
        ]
    );
}

#[tokio::test]
async fn responses_protocol_is_reported_as_a_wire_mismatch() {
    let body = "data: {\"type\":\"response.created\",\"response\":{}}\n\n";
    let server = FakeServer::start(vec![FakeResponse::sse(body)]).await;
    let provider = provider(&server.base_url());

    let stream = provider
        .stream(request(false))
        .await
        .expect("response headers");
    let results: Vec<_> = stream.collect().await;
    assert_eq!(results.len(), 1);
    let err = results[0].as_ref().expect_err("wire mismatch").clone();
    assert_eq!(err.kind(), ErrorKind::WireMismatch);
    let info = err.wire_mismatch_info().expect("typed mismatch");
    assert_eq!(info.wire_format, "openai_chat");
    assert_eq!(info.try_instead, "openai_responses");
    assert!(err
        .to_string()
        .contains("Upstream answered with openai_responses events while wireFormat=openai_chat"));
}

#[tokio::test]
async fn http_error_text_matches_node_and_never_contains_the_key() {
    let server = FakeServer::start(vec![FakeResponse::error(
        502,
        "Bad Gateway",
        "upstream sad",
    )])
    .await;
    let provider = provider(&server.base_url());

    let err = match provider.stream(request(false)).await {
        Ok(_) => panic!("expected an HTTP error"),
        Err(err) => err,
    };
    let url = format!("{}/v1/chat/completions", server.base_url());
    assert_eq!(
        err.to_string(),
        format!("LLM request failed: 502 Bad Gateway ({url}) · upstream sad")
    );
    assert_eq!(err.kind(), ErrorKind::Http);
    assert_eq!(err.status(), Some(502));
    assert!(err.is_retryable());
    assert!(!err.to_string().contains(KEY));
}

#[tokio::test]
async fn non_retryable_http_status_keeps_its_classification() {
    let server = FakeServer::start(vec![FakeResponse::error(
        400,
        "Bad Request",
        "model_not_found",
    )])
    .await;
    let provider = provider(&server.base_url());

    let err = match provider.stream(request(false)).await {
        Ok(_) => panic!("expected an HTTP error"),
        Err(err) => err,
    };
    assert_eq!(err.status(), Some(400));
    assert!(!err.is_retryable());
}

#[tokio::test]
async fn request_deadline_fires_before_headers_arrive() {
    let server = FakeServer::start(vec![
        FakeResponse::sse(stream_body()).delayed_headers(Duration::from_millis(500))
    ])
    .await;
    let provider = provider(&server.base_url());

    let mut request = request(false);
    request.timeouts.request = Some(Duration::from_millis(60));
    let err = match provider.stream(request).await {
        Ok(_) => panic!("expected a request timeout"),
        Err(err) => err,
    };
    assert_eq!(err.kind(), ErrorKind::Timeout);
    assert_eq!(err.to_string(), "LLM request timed out after 60ms");
    assert!(err.is_retryable());
}

#[tokio::test]
async fn idle_deadline_fires_between_stream_chunks() {
    let server = FakeServer::start(vec![
        FakeResponse::sse(stream_body()).chunked(8, Duration::from_millis(150))
    ])
    .await;
    let provider = provider(&server.base_url());

    let mut request = request(false);
    request.timeouts.idle = Some(Duration::from_millis(40));
    let stream = provider.stream(request).await.expect("response headers");

    let results: Vec<_> = stream.collect().await;
    assert_eq!(results.len(), 1);
    let err = results[0].as_ref().expect_err("idle timeout").clone();
    assert_eq!(err.kind(), ErrorKind::Timeout);
    assert_eq!(
        err.to_string(),
        "LLM stream timed out after 40ms without data"
    );
}

#[tokio::test]
async fn cancellation_mid_stream_ends_without_a_finish_item() {
    let body = sse_event(json!({"choices": [{"delta": {"content": "hello"}}]}));
    let server = FakeServer::start(vec![
        FakeResponse::sse(body).keep_open(Duration::from_secs(5))
    ])
    .await;
    let provider = provider(&server.base_url());

    let request = request(true);
    let cancel = request.cancel.clone();
    let mut stream = provider.stream(request).await.expect("response headers");

    assert_eq!(
        stream.next().await.expect("first item").expect("ok"),
        StreamItem::text("hello")
    );
    cancel.cancel();
    assert!(
        stream.next().await.is_none(),
        "abort must not invent a finish item"
    );
}

#[tokio::test]
async fn cancellation_before_send_returns_an_empty_stream() {
    let server = FakeServer::start(vec![FakeResponse::sse(stream_body())]).await;
    let provider = provider(&server.base_url());

    let request = request(false);
    request.cancel.cancel();
    let stream = provider
        .stream(request)
        .await
        .expect("cancelled request is not an error");
    assert!(collect_ok(stream).await.is_empty());
    assert!(server.requests().is_empty(), "no request should be sent");
}
