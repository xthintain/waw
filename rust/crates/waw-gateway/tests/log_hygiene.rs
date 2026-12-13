//! Captured-log hygiene: only pathnames, never `?token=` or JWTs.
//!
//! AUDIT A-14 / RT-10: the Node gateway logs `req.url`, which leaks WS tokens.
//! These tests drive real requests through the Rust router with a capturing
//! [`CaptureSink`] and fail on any token-bearing log record.

mod common;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;

use common::{
    access_token, http_request, spawn_gateway_for, spawn_gateway_with_logs, spawn_upstream,
    unused_addr, TEST_SECRET,
};

async fn spawn_ws_echo() -> (std::net::SocketAddr, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ws upstream");
    let addr = listener.local_addr().expect("ws addr");
    let handle = tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        let Ok(mut socket) = tokio_tungstenite::accept_async(stream).await else {
            return;
        };
        while let Some(Ok(message)) = socket.next().await {
            if matches!(message, Message::Text(_) | Message::Binary(_))
                && socket.send(message).await.is_err()
            {
                break;
            }
        }
    });
    (addr, handle)
}

fn assert_clean(lines: &[String], forbidden: &[&str]) {
    assert!(!lines.is_empty(), "expected captured log records");
    for line in lines {
        let lower = line.to_ascii_lowercase();
        assert!(
            !lower.contains("token="),
            "log leaked a query token: {line}"
        );
        assert!(
            !lower.contains("access_token="),
            "log leaked an access_token query parameter: {line}"
        );
        assert!(!line.contains("eyJ"), "log leaked a JWT: {line}");
        for needle in forbidden {
            assert!(!line.contains(needle), "log leaked {needle}: {line}");
        }
    }
}

#[tokio::test]
async fn api_logs_record_pathname_only() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;

    // Build the gateway manually so the sink can be inspected afterwards.
    let logs = std::sync::Arc::new(waw_gateway::logging::CaptureSink::new());
    let config = common::base_config(agent.addr, auth.addr, None);
    let gateway = spawn_gateway_with_logs(config, logs).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let secret_query = "SECRET-QUERY-VALUE";
    let response = http_request(
        gateway.addr,
        Method::GET,
        &format!("/api/sessions?token={secret_query}&access_token=eyJhbGciOiJIUzI1NiJ9.e30.sig"),
        &[("authorization", &format!("Bearer {token}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);

    let lines = gateway.logs.json_lines();
    assert_clean(&lines, &[secret_query, token.as_str()]);
    assert!(
        gateway
            .logs
            .records()
            .iter()
            .any(|record| record.pathname.as_deref() == Some("/api/sessions")),
        "pathname record missing: {lines:?}"
    );
    assert!(
        gateway
            .logs
            .records()
            .iter()
            .all(|record| record.pathname.is_none()
                || !record.pathname.as_deref().unwrap_or("").contains('?')),
        "pathname must not contain a query string"
    );
}

#[tokio::test]
async fn guard_rejection_logs_do_not_contain_the_token() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let bad_token = "eyJhbGciOiJIUzI1NiJ9.bm90LWEtdG9rZW4.c2lnbmF0dXJl";
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions?token=SECRET-QUERY",
        &[("authorization", &format!("Bearer {bad_token}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);

    let lines = gateway.logs.json_lines();
    assert_clean(&lines, &[bad_token, "SECRET-QUERY"]);
}

#[tokio::test]
async fn websocket_upgrade_logs_do_not_contain_the_token() {
    let upstream = spawn_ws_echo().await;
    let auth = unused_addr().await;
    // Upstream here is the WS server; the HTTP client ports are unused.
    let config = common::base_config(upstream.0, auth, None);
    let gateway = spawn_gateway_with_logs(
        config,
        std::sync::Arc::new(waw_gateway::logging::CaptureSink::new()),
    )
    .await;

    let jwt = access_token(TEST_SECRET, "user-1", "user@example.com");
    let url = gateway.ws_url(&format!("/agent?token={jwt}&client=web"));
    let (mut socket, _) = timeout(
        Duration::from_secs(3),
        tokio_tungstenite::connect_async(url.as_str()),
    )
    .await
    .expect("handshake timed out")
    .expect("websocket connect");

    socket
        .send(Message::Text("ping".into()))
        .await
        .expect("send");
    let echo = timeout(Duration::from_secs(3), socket.next())
        .await
        .expect("echo timed out")
        .expect("stream")
        .expect("message");
    assert_eq!(echo, Message::Text("ping".into()));
    let _ = socket.close(None).await;

    let lines = gateway.logs.json_lines();
    assert_clean(&lines, &[jwt.as_str(), "SECRET-QUERY"]);
    assert!(
        gateway
            .logs
            .records()
            .iter()
            .any(|record| record.pathname.as_deref() == Some("/agent")),
        "expected an /agent access record: {lines:?}"
    );
}
