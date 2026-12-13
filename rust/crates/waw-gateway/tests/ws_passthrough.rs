//! Byte-equal, no-buffering `/agent` WebSocket proxy tests.
//!
//! The upstream is a real tokio-tungstenite server. The gateway is only
//! expected to move bytes: every payload (including non-UTF-8 binary) must
//! arrive unchanged, frames must not be merged, and a frame must cross the
//! gateway before the upstream produces the next one.

mod common;

use std::time::Duration;

use axum::http::StatusCode;
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;

use common::{http_get, spawn_gateway_for, unused_addr, TestGateway};

const WS_TIMEOUT: Duration = Duration::from_secs(3);

async fn gateway_for_ws(upstream: std::net::SocketAddr) -> TestGateway {
    let auth = unused_addr().await;
    spawn_gateway_for(upstream, auth).await
}

/// Echoes text/binary messages and reports the upgrade URI it received.
async fn spawn_ws_echo() -> (
    std::net::SocketAddr,
    oneshot::Receiver<String>,
    JoinHandle<()>,
) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ws upstream");
    let addr = listener.local_addr().expect("ws addr");
    let (tx, rx) = oneshot::channel();
    let handle = tokio::spawn(async move {
        let Ok((stream, _)) = listener.accept().await else {
            return;
        };
        let mut report = Some(tx);
        let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(
            stream,
            move |request: &tokio_tungstenite::tungstenite::handshake::server::Request,
                  response: tokio_tungstenite::tungstenite::handshake::server::Response| {
                if let Some(report) = report.take() {
                    let _ = report.send(request.uri().to_string());
                }
                Ok(response)
            },
        )
        .await
        else {
            return;
        };
        while let Some(message) = socket.next().await {
            let Ok(message) = message else {
                break;
            };
            match message {
                Message::Text(_) | Message::Binary(_) => {
                    if socket.send(message).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    });
    (addr, rx, handle)
}

#[tokio::test]
async fn passes_websocket_frames_byte_for_byte() {
    let (upstream, uri_report, _handle) = spawn_ws_echo().await;
    let gateway = gateway_for_ws(upstream).await;

    let url = gateway.ws_url("/agent?token=SECRET-TOKEN&client=web");
    let (mut socket, _) = tokio_tungstenite::connect_async(url.as_str())
        .await
        .expect("websocket connect through gateway");

    let uri = timeout(WS_TIMEOUT, uri_report)
        .await
        .expect("upstream handshake observed")
        .expect("uri reported");
    assert_eq!(uri, "/agent?token=SECRET-TOKEN&client=web");

    let payloads = vec![
        Message::Text("hello-世界".into()),
        Message::Binary((0u8..=255).collect::<Vec<_>>().into()),
        Message::Text("{\"token\":\"abc\",\"n\":1}".into()),
        Message::Binary(vec![0xde, 0xad, 0xbe, 0xef, 0x00, 0xff].into()),
        Message::Text(String::new().into()),
    ];

    for payload in payloads {
        socket.send(payload.clone()).await.expect("send frame");
        let echoed = timeout(WS_TIMEOUT, socket.next())
            .await
            .expect("echo arrived")
            .expect("stream open")
            .expect("message");
        assert_eq!(echoed, payload, "gateway must not alter frame bytes");
    }

    let _ = socket.close(None).await;
}

/// Sends `first`, waits for the client's `go`, then sends `second`.
/// A gateway that buffers the upstream direction deadlocks this test.
async fn spawn_gated_ws() -> (std::net::SocketAddr, JoinHandle<()>) {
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
        if socket.send(Message::Text("first".into())).await.is_err() {
            return;
        }
        let Some(Ok(trigger)) = socket.next().await else {
            return;
        };
        assert_eq!(trigger, Message::Text("go".into()));
        let _ = socket.send(Message::Text("second".into())).await;
        while socket.next().await.is_some() {}
    });
    (addr, handle)
}

#[tokio::test]
async fn streams_frames_without_buffering_upstream_output() {
    let (upstream, _handle) = spawn_gated_ws().await;
    let gateway = gateway_for_ws(upstream).await;

    let (mut socket, _) =
        tokio_tungstenite::connect_async(gateway.ws_url("/agent?token=x").as_str())
            .await
            .expect("websocket connect through gateway");

    let first = timeout(WS_TIMEOUT, socket.next())
        .await
        .expect("first frame must reach the client before `second` exists")
        .expect("stream open")
        .expect("message");
    assert_eq!(first, Message::Text("first".into()));

    socket
        .send(Message::Text("go".into()))
        .await
        .expect("send trigger");

    let second = timeout(WS_TIMEOUT, socket.next())
        .await
        .expect("second frame arrived")
        .expect("stream open")
        .expect("message");
    assert_eq!(second, Message::Text("second".into()));

    let _ = socket.close(None).await;
}

/// Sends two adjacent upstream frames in one burst.
async fn spawn_two_frame_ws() -> (std::net::SocketAddr, JoinHandle<()>) {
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
        let _ = socket.send(Message::Text("one".into())).await;
        let _ = socket.send(Message::Text("two".into())).await;
        while socket.next().await.is_some() {}
    });
    (addr, handle)
}

#[tokio::test]
async fn does_not_coalesce_adjacent_frames() {
    let (upstream, _handle) = spawn_two_frame_ws().await;
    let gateway = gateway_for_ws(upstream).await;

    let (mut socket, _) =
        tokio_tungstenite::connect_async(gateway.ws_url("/agent?token=x").as_str())
            .await
            .expect("websocket connect through gateway");

    let first = timeout(WS_TIMEOUT, socket.next())
        .await
        .expect("first frame")
        .expect("stream open")
        .expect("message");
    let second = timeout(WS_TIMEOUT, socket.next())
        .await
        .expect("second frame")
        .expect("stream open")
        .expect("message");
    assert_eq!(first, Message::Text("one".into()));
    assert_eq!(second, Message::Text("two".into()));

    let _ = socket.close(None).await;
}

#[tokio::test]
async fn non_upgrade_requests_are_rejected_locally() {
    let upstream = unused_addr().await;
    let gateway = gateway_for_ws(upstream).await;

    let response = http_get(gateway.addr, "/agent?token=SECRET").await;
    assert_eq!(response.status, StatusCode::BAD_REQUEST);
    assert_eq!(response.json()["statusCode"], 400);
}

#[tokio::test]
async fn unreachable_agent_returns_502() {
    let dead = unused_addr().await;
    let gateway = gateway_for_ws(dead).await;

    let result = tokio_tungstenite::connect_async(gateway.ws_url("/agent?token=x").as_str()).await;
    // tungstenite surfaces the non-101 response as a handshake error.
    match result {
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
        }
        other => panic!("expected a 502 handshake response, got {other:?}"),
    }
}
