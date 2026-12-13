//! HTTP skeleton: identity, `/tools`, SSE replay/framing, CORS, and shutdown.
//!
//! The server binds `127.0.0.1:0`; nothing here touches the running Node host
//! or port 5191.

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::http::{header, HeaderMap, Method, StatusCode};
use serde_json::json;

use common::{get, next_event, open_sse, request, spawn, test_state, TEST_INSTANCE, TEST_PID};
use waw_host::{EventHub, EventHubOptions, HostToolEntry, StaticInventory};

fn header_value(headers: &HeaderMap, name: header::HeaderName) -> String {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned()
}

#[tokio::test]
async fn health_reports_the_frozen_tui_host_identity() {
    let host = spawn(test_state()).await;
    let response = get(host.addr, "/health").await;

    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(
        response.text(),
        format!(
            r#"{{"ok":true,"ready":true,"instance":"{TEST_INSTANCE}","service":"tui-host","protocol":1,"pid":{TEST_PID}}}"#
        )
    );
    assert_eq!(
        header_value(&response.headers, header::CONTENT_TYPE),
        "application/json; charset=utf-8"
    );
    // Node answers `sendJson(..., { Connection: 'close' })`.
    assert_eq!(header_value(&response.headers, header::CONNECTION), "close");

    // Trailing slashes normalize exactly like the Node router.
    let slash = get(host.addr, "/health/").await;
    assert_eq!(slash.status, StatusCode::OK);
    assert_eq!(slash.body, response.body);
}

#[tokio::test]
async fn tools_serves_the_inventory_shape() {
    let inventory = Arc::new(StaticInventory::new(vec![HostToolEntry::builtin(
        "shell::exec",
        "run a command",
    )]));
    let host = spawn(test_state().with_inventory(inventory)).await;
    let response = get(host.addr, "/tools").await;

    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(
        response.json(),
        json!({
            "tools": [{
                "kind": "tool",
                "name": "shell::exec",
                "desc": "run a command",
                "state": "loaded",
                "source": "builtin",
            }]
        })
    );

    let empty = spawn(test_state()).await;
    assert_eq!(get(empty.addr, "/tools").await.json(), json!({"tools": []}));
}

#[tokio::test]
async fn unknown_routes_answer_404_with_the_normalized_path() {
    let host = spawn(test_state()).await;
    let response = get(host.addr, "/nope/?x=1").await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);
    assert_eq!(
        response.json(),
        json!({"ok": false, "message": "not found: /nope"})
    );
}

#[tokio::test]
async fn origins_are_refused_or_reflected() {
    let host = spawn(test_state()).await;

    let refused = request(
        host.addr,
        Method::GET,
        "/health",
        &[("origin", "https://evil.example")],
        None,
    )
    .await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    assert_eq!(
        refused.json(),
        json!({"ok": false, "message": "origin not allowed"})
    );
    // The refusal still carries CORS headers so the page can read the reason.
    assert_eq!(
        header_value(&refused.headers, header::ACCESS_CONTROL_ALLOW_ORIGIN),
        "https://evil.example"
    );

    let allowed = request(
        host.addr,
        Method::GET,
        "/tools",
        &[("origin", "http://localhost:5190")],
        None,
    )
    .await;
    assert_eq!(allowed.status, StatusCode::OK);
    assert_eq!(
        header_value(&allowed.headers, header::ACCESS_CONTROL_ALLOW_ORIGIN),
        "http://localhost:5190"
    );
    assert_eq!(header_value(&allowed.headers, header::VARY), "Origin");
}

#[tokio::test]
async fn preflight_is_204_with_cors_headers() {
    let host = spawn(test_state()).await;
    let response = request(host.addr, Method::OPTIONS, "/events", &[], None).await;
    assert_eq!(response.status, StatusCode::NO_CONTENT);
    assert_eq!(
        header_value(&response.headers, header::ACCESS_CONTROL_ALLOW_ORIGIN),
        "*"
    );
    assert_eq!(
        header_value(&response.headers, header::ACCESS_CONTROL_ALLOW_METHODS),
        "GET,POST,OPTIONS"
    );
}

async fn read_bootstrap(connection: &mut common::SseConnection) -> serde_json::Value {
    let start = next_event(connection).await;
    assert_eq!(start.id, None, "bootstrap frames carry no id");
    let start_json = start.json();
    assert_eq!(start_json["type"], "host");
    assert_eq!(start_json["bootstrap"], "start");
    assert_eq!(start_json["instance"], TEST_INSTANCE);

    let done = next_event(connection).await;
    assert_eq!(done.id, None);
    assert_eq!(done.json()["bootstrap"], "done");
    start_json
}

#[tokio::test]
async fn events_bootstrap_then_replay_with_ids() {
    let host = spawn(test_state()).await;
    host.state
        .hub()
        .publish(json!({"type": "state", "state": "run", "sessionId": "s"}));
    host.state
        .hub()
        .publish(json!({"type": "state", "state": "idle", "sessionId": "s"}));

    let mut connection = open_sse(host.addr, "/events?after=0", &[]).await;
    let start = read_bootstrap(&mut connection).await;
    assert_eq!(start["cursor"], 2);
    assert_eq!(start["oldest"], 1);
    assert!(start.get("gap").is_none());

    let first = next_event(&mut connection).await;
    assert_eq!(first.id, Some(1));
    assert_eq!(
        first.json(),
        json!({"type": "state", "state": "run", "sessionId": "s"})
    );

    let second = next_event(&mut connection).await;
    assert_eq!(second.id, Some(2));
    assert_eq!(
        second.json(),
        json!({"type": "state", "state": "idle", "sessionId": "s"})
    );
}

#[tokio::test]
async fn last_event_id_wins_over_a_stale_after_parameter() {
    let host = spawn(test_state()).await;
    for index in 1..=3 {
        host.state
            .hub()
            .publish(json!({"type": "session_updated", "title": format!("t{index}")}));
    }

    let mut connection = open_sse(host.addr, "/events?after=0", &[("last-event-id", "2")]).await;
    read_bootstrap(&mut connection).await;

    // `?after=0` would replay 1 and 2; the header must win and replay only 3.
    let frame = next_event(&mut connection).await;
    assert_eq!(frame.id, Some(3));
    assert_eq!(frame.json()["title"], "t3");
}

#[tokio::test]
async fn after_minus_one_streams_only_new_frames() {
    let host = spawn(test_state()).await;
    host.state
        .hub()
        .publish(json!({"type": "session_updated", "title": "old-1"}));
    host.state
        .hub()
        .publish(json!({"type": "session_updated", "title": "old-2"}));

    let mut connection = open_sse(host.addr, "/events?after=-1", &[]).await;
    let start = read_bootstrap(&mut connection).await;
    assert_eq!(start["cursor"], 2);
    assert_eq!(start["oldest"], 1);

    host.state
        .hub()
        .publish(json!({"type": "session_updated", "title": "new"}));
    let frame = next_event(&mut connection).await;
    assert_eq!(frame.id, Some(3));
    assert_eq!(frame.json()["title"], "new");
}

#[tokio::test]
async fn a_cursor_older_than_the_ring_reports_a_gap() {
    let hub = EventHub::with_options(EventHubOptions {
        capacity: 2,
        coalesce: Duration::from_millis(50),
    });
    let host = spawn(test_state().with_hub(hub)).await;
    for index in 0..5 {
        host.state
            .hub()
            .publish(json!({"type": "session_updated", "title": format!("t{index}")}));
    }

    let mut connection = open_sse(host.addr, "/events?after=1", &[]).await;
    let start = read_bootstrap(&mut connection).await;
    assert_eq!(start["cursor"], 5);
    assert_eq!(start["oldest"], 4);
    assert_eq!(start["gap"], true);

    assert_eq!(next_event(&mut connection).await.id, Some(4));
    assert_eq!(next_event(&mut connection).await.id, Some(5));
}

#[tokio::test]
async fn pings_have_no_id_and_are_not_replayed() {
    let host = spawn(test_state()).await;
    let mut connection = open_sse(host.addr, "/events", &[]).await;
    read_bootstrap(&mut connection).await;

    host.state.hub().broadcast_ephemeral(json!({
        "type": "host",
        "state": "ready",
        "instance": TEST_INSTANCE,
    }));
    let ping = next_event(&mut connection).await;
    assert_eq!(ping.id, None);
    assert_eq!(ping.json()["type"], "host");
    assert_eq!(host.state.hub().latest_seq(), 0);

    // A reconnect from zero replays the (empty) ring, never the old ping.
    let mut again = open_sse(host.addr, "/events?after=0", &[]).await;
    read_bootstrap(&mut again).await;
    assert!(
        tokio::time::timeout(Duration::from_millis(150), again.next())
            .await
            .is_err(),
        "an ephemeral ping must not be replayed"
    );
}

#[tokio::test]
async fn shutdown_ends_sse_streams_and_the_accept_loop() {
    let host = spawn(test_state()).await;
    let mut connection = open_sse(host.addr, "/events", &[]).await;
    read_bootstrap(&mut connection).await;

    let response = request(host.addr, Method::POST, "/shutdown", &[], None).await;
    assert_eq!(response.status, StatusCode::ACCEPTED);
    assert_eq!(response.json(), json!({"ok": true, "stopping": true}));

    // Graceful shutdown would hang forever if the open SSE response were not
    // ended by the same signal.
    let end = tokio::time::timeout(Duration::from_secs(2), connection.next())
        .await
        .expect("SSE stream must end on shutdown");
    assert!(end.is_none(), "stream ends cleanly");
    assert!(host.join().await, "accept loop finishes");
}
