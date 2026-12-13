//! End-to-end tests against the scripted fake sidecar (`src/bin/fake-waw-tools.rs`).
//!
//! These cover the protocol contract rather than the tool implementations:
//! out-of-order correlation, malformed and oversized frames, the exact timeout
//! sentence, cancel-then-keep-waiting, and child-exit fail-all. The real binary
//! is exercised by the ignored test at the bottom.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::json;
use waw_contracts::tools::{CallToolResult, ToolContent};
use waw_tools_host::{
    resolve_waw_tools_binary, CallOptions, CancellationToken, HostError, WawToolsHost, MAX_FRAME,
    SIDECAR_TOOL_COUNT, TS_ONLY_TOOL_COUNT,
};

fn fake_binary() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_fake-waw-tools"))
}

fn host() -> WawToolsHost {
    WawToolsHost::new(Some(fake_binary()))
}

fn options(timeout: Duration) -> CallOptions {
    CallOptions::new(std::env::temp_dir()).with_timeout(timeout)
}

fn first_text(result: CallToolResult) -> String {
    result
        .content
        .into_iter()
        .find_map(|block| match block {
            ToolContent::Text { text } => Some(text),
            ToolContent::Json { .. } => None,
        })
        .unwrap_or_default()
}

async fn call_text(
    host: &WawToolsHost,
    name: &str,
    timeout: Duration,
) -> Result<String, HostError> {
    let result = host.call(name, json!({}), options(timeout)).await?;
    Ok(first_text(result))
}

#[tokio::test]
async fn hello_ping_and_catalog_snapshot() {
    let host = host();
    assert!(host.available());
    assert!(host.catalog().is_none());

    let hello = host.hello(Duration::from_secs(5)).await.expect("hello");
    assert_eq!(hello.protocol, 1);
    assert_eq!(hello.version, "fake-waw-tools");
    assert_eq!(
        hello.tools,
        vec!["fs::read_file", "misc::echo", "skill::read"]
    );
    assert_eq!(
        host.catalog().expect("cached snapshot"),
        hello,
        "hello must cache the snapshot"
    );

    let pong = host.ping(Duration::from_secs(5)).await.expect("ping");
    assert_eq!(pong["pong"], true);
    host.close().await;
}

#[tokio::test]
async fn call_returns_the_contract_shape() {
    let host = host();
    let result = host
        .call(
            "fast",
            json!({"text": "ignored"}),
            options(Duration::from_secs(5)),
        )
        .await
        .expect("call");
    assert_eq!(result.is_error, Some(false));
    assert_eq!(first_text(result), "fast");
    host.close().await;
}

#[tokio::test]
async fn concurrent_calls_match_out_of_order_replies() {
    let host = host();
    let slow_host = host.clone();
    let slow =
        tokio::spawn(async move { call_text(&slow_host, "slow", Duration::from_secs(5)).await });

    // Let the slow request reach the fake before the fast one so the replies
    // are genuinely out of order.
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert!(!slow.is_finished(), "slow call should still be pending");

    let fast = call_text(&host, "fast", Duration::from_secs(5))
        .await
        .expect("fast call");
    assert_eq!(fast, "fast");
    assert!(
        !slow.is_finished(),
        "the fast reply must not have settled the slow call"
    );

    let slow = slow.await.expect("join").expect("slow call");
    assert_eq!(slow, "slow");
    host.close().await;
}

#[tokio::test]
async fn timeout_uses_the_exact_sentence_and_sends_cancel() {
    let host = host();
    let error = call_text(&host, "hang", Duration::from_millis(80))
        .await
        .expect_err("hang must time out");
    assert_eq!(error.to_string(), "call timed out after 80ms");
    match error {
        HostError::Timeout {
            method, timeout_ms, ..
        } => {
            assert_eq!(method, "call");
            assert_eq!(timeout_ms, 80);
        }
        other => panic!("expected a timeout, got {other:?}"),
    }

    // The timeout writes `cancel` before it returns, and the fake handles
    // `cancel` synchronously, so the next `stats` call observes it.
    let stats = call_text(&host, "stats", Duration::from_secs(5))
        .await
        .expect("stats");
    assert!(stats.contains("\"cancels\":1"), "stats were {stats}");
    host.close().await;
}

#[tokio::test]
async fn abort_sends_cancel_and_keeps_waiting() {
    let host = host();
    let token = CancellationToken::new();
    let calling_host = host.clone();
    let calling_token = token.clone();
    let call = tokio::spawn(async move {
        calling_host
            .call(
                "abort-me",
                json!({}),
                options(Duration::from_secs(5)).with_cancel(calling_token),
            )
            .await
            .map(first_text)
    });

    tokio::time::sleep(Duration::from_millis(50)).await;
    token.cancel();

    let text = tokio::time::timeout(Duration::from_secs(3), call)
        .await
        .expect("call keeps waiting for the sidecar")
        .expect("task did not panic")
        .expect("abort is not a transport failure");
    assert_eq!(text, "aborted-after-cancel");
    host.close().await;
}

#[tokio::test]
async fn an_already_cancelled_token_aborts_before_spawning() {
    let host = host();
    let token = CancellationToken::new();
    token.cancel();
    let error = host
        .call(
            "fast",
            json!({}),
            options(Duration::from_secs(5)).with_cancel(token),
        )
        .await
        .expect_err("must abort");
    assert_eq!(error.to_string(), "aborted");
}

#[tokio::test]
async fn malformed_frames_are_skipped() {
    let host = host();
    let text = call_text(&host, "malformed", Duration::from_secs(5))
        .await
        .expect("a non-JSON body must not kill the reader");
    assert_eq!(text, "malformed-ok");
    host.close().await;
}

#[tokio::test]
async fn an_oversized_incoming_frame_fails_every_pending_call() {
    let host = host();
    let error = call_text(&host, "oversize", Duration::from_secs(5))
        .await
        .expect_err("oversized length must be fatal");
    assert_eq!(
        error.to_string(),
        format!("invalid waw-tools frame size {}", MAX_FRAME + 1)
    );
}

#[tokio::test]
async fn an_oversized_outgoing_body_is_rejected() {
    let host = host();
    let error = host
        .call(
            "fast",
            json!({"blob": "x".repeat(MAX_FRAME + 16)}),
            options(Duration::from_secs(5)),
        )
        .await
        .expect_err("oversized request must not be written");
    let message = error.to_string();
    assert!(
        message.starts_with("waw-tools frame too large (") && message.ends_with(" bytes)"),
        "unexpected message: {message}"
    );
}

#[tokio::test]
async fn child_crash_fails_pending_calls_and_the_next_call_respawns() {
    let host = host();
    let started = Instant::now();
    let error = call_text(&host, "crash", Duration::from_secs(10))
        .await
        .expect_err("crash must fail the call");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "a crash must not wait for the request timeout"
    );
    let message = error.to_string();
    assert!(
        message == "waw-tools stdout ended" || message == "waw-tools rpc closed",
        "unexpected crash message: {message}"
    );

    // The exited child must be replaced lazily, not turned into a permanent
    // unavailable host.
    let text = call_text(&host, "fast", Duration::from_secs(5))
        .await
        .expect("respawned child answers");
    assert_eq!(text, "fast");
    host.close().await;
}

#[tokio::test]
async fn remote_errors_keep_the_sidecar_text() {
    let host = host();
    let error = call_text(&host, "fail", Duration::from_secs(5))
        .await
        .expect_err("ok=false");
    assert_eq!(error.to_string(), "boom");

    let empty = call_text(&host, "fail-empty", Duration::from_secs(5))
        .await
        .expect_err("ok=false with empty error");
    assert_eq!(empty.to_string(), "call failed");
    host.close().await;
}

#[tokio::test]
async fn a_missing_binary_is_unavailable_without_spawning() {
    let host = WawToolsHost::new(None);
    assert!(!host.available());
    assert_eq!(host.unavailable_reason(), "waw-tools binary not found");
    let error = host
        .ping(Duration::from_secs(1))
        .await
        .expect_err("unavailable host must refuse");
    assert_eq!(error.to_string(), "waw-tools binary not found");
}

/// The real binary is intentionally outside the default test run: it is a
/// build artifact of the Node/TUI workflow and may be absent on a clean
/// checkout. Run with:
///
/// ```text
/// CARGO_BUILD_JOBS=1 cargo test -p waw-tools-host -- --ignored
/// ```
#[tokio::test]
#[ignore = "requires native/waw-tools (dist or target/release); run with --ignored"]
async fn real_sidecar_hello_lists_the_39_migrated_tools() {
    let Some(binary) = resolve_waw_tools_binary() else {
        eprintln!("skipping: waw-tools binary not found");
        return;
    };
    let host = WawToolsHost::new(Some(binary));
    let hello = host.hello(Duration::from_secs(10)).await.expect("hello");
    assert_eq!(hello.protocol, 1);
    assert_eq!(
        hello.tools.len(),
        SIDECAR_TOOL_COUNT,
        "the sidecar executes {SIDECAR_TOOL_COUNT} tools; the other {TS_ONLY_TOOL_COUNT} \
         catalogue entries remain TypeScript"
    );
    let mut sorted = hello.tools.clone();
    sorted.sort();
    assert_eq!(sorted, hello.tools, "hello must be name-sorted");

    for name in [
        "misc::echo",
        "fs::read_file",
        "skill::read",
        "bdy::ls",
        "mem::read_graph",
        "cmd::plan::get",
    ] {
        assert!(
            hello.tools.iter().any(|tool| tool == name),
            "hello is missing {name}"
        );
    }

    let result = host
        .call(
            "misc::echo",
            json!({"text": "hello from rust"}),
            options(Duration::from_secs(10)),
        )
        .await
        .expect("real echo call");
    assert_eq!(first_text(result), "hello from rust");
    host.close().await;
}
