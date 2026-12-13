//! Byte-transparent `/agent` WebSocket reverse proxy.
//!
//! The Node gateway (`shared/proxy-agent-ws.ts`) does not re-frame the
//! WebSocket: it forwards the client's upgrade request to agent-service,
//! relays the `101` response, then pipes the two raw sockets. This module
//! reproduces exactly that shape:
//!
//! 1. the inbound upgrade request headers (including `Sec-WebSocket-Key`) are
//!    written to agent-service with only `Host` replaced;
//! 2. the upstream `101` head is parsed just enough to relay its headers and
//!    any bytes that already followed the head;
//! 3. after both sides are upgraded, the raw byte streams are copied in both
//!    directions with no frame decoding, re-encoding, buffering, or 50 ms
//!    coalescing. The coalescer lives in `waw-agent` / the TUI `EventHub`.
//!
//! Query strings (`?token=...`) are forwarded upstream verbatim but never
//! logged; log records carry only the pathname.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use hyper::upgrade::{OnUpgrade, Upgraded};
use hyper_util::rt::TokioIo;
use serde_json::json;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::auth::RequestId;
use crate::config::Upstream;
use crate::logging::{LogLevel, LogRecord, LogSink};
use crate::state::AppState;

/// Upper bound for the upstream HTTP response head (headers only).
const MAX_HEAD_BYTES: usize = 64 * 1024;

#[derive(Debug, Error)]
enum WsError {
    #[error("upstream connect failed")]
    Connect(#[source] std::io::Error),
    #[error("upstream io failed")]
    Io(#[source] std::io::Error),
    #[error("upstream closed before responding")]
    Eof,
    #[error("upstream response head too large")]
    HeadTooLarge,
    #[error("malformed upstream response")]
    Malformed,
}

struct UpstreamUpgrade {
    status: u16,
    headers: Vec<(String, Vec<u8>)>,
    head: Vec<u8>,
    stream: TcpStream,
}

/// `any(/agent, /agent/*)` handler.
pub async fn agent_ws_proxy(State(state): State<AppState>, mut request: Request) -> Response {
    let request_id = request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
        .unwrap_or_else(|| "unknown".to_owned());
    let pathname = request.uri().path().to_owned();

    let on_upgrade = request.extensions_mut().remove::<OnUpgrade>();
    let Some(on_upgrade) = on_upgrade else {
        state.logs.record(&LogRecord::event(
            LogLevel::Warn,
            "agentWs.upgrade.rejected",
            Some(request_id.clone()),
            Some(pathname),
            Some("expected websocket upgrade".to_owned()),
        ));
        return client_error(&request_id, "expected websocket upgrade");
    };
    if !is_websocket_upgrade(request.headers()) {
        state.logs.record(&LogRecord::event(
            LogLevel::Warn,
            "agentWs.upgrade.rejected",
            Some(request_id.clone()),
            Some(pathname),
            Some("headers are not a websocket upgrade".to_owned()),
        ));
        return client_error(&request_id, "expected websocket upgrade");
    }

    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str().to_owned())
        .unwrap_or_else(|| "/".to_owned());
    let headers = request.headers().clone();
    let agent = state.config.agent_service_url.clone();
    let timeout = state.config.ws_handshake_timeout;

    let outcome = tokio::time::timeout(
        timeout,
        upstream_handshake(&agent, &path_and_query, &headers),
    )
    .await;

    let upstream = match outcome {
        Ok(Ok(upstream)) => upstream,
        Ok(Err(error)) => {
            state.logs.record(&LogRecord::event(
                LogLevel::Error,
                "agentWs.upgrade.failed",
                Some(request_id.clone()),
                Some(pathname),
                Some(error.to_string()),
            ));
            return bad_gateway(&request_id, "agent websocket upgrade failed");
        }
        Err(_) => {
            state.logs.record(&LogRecord::event(
                LogLevel::Error,
                "agentWs.upgrade.failed",
                Some(request_id.clone()),
                Some(pathname),
                Some("upstream handshake timed out".to_owned()),
            ));
            return bad_gateway(&request_id, "agent websocket upgrade failed");
        }
    };

    if upstream.status != 101 {
        state.logs.record(&LogRecord::event(
            LogLevel::Error,
            "agentWs.upgrade.failed",
            Some(request_id.clone()),
            Some(pathname),
            Some(format!("upstream status {}", upstream.status)),
        ));
        return bad_gateway(&request_id, "agent websocket upgrade rejected");
    }

    let Some(response) = switching_protocols_response(&upstream.headers) else {
        return bad_gateway(&request_id, "invalid agent websocket response");
    };

    state.logs.record(&LogRecord::event(
        LogLevel::Info,
        "agentWs.upgrade.start",
        Some(request_id.clone()),
        Some(pathname.clone()),
        None,
    ));

    spawn_bridge(
        state.logs.clone(),
        request_id,
        pathname,
        on_upgrade,
        upstream,
    );
    response
}

/// Connect to agent-service and perform the upstream WebSocket handshake.
async fn upstream_handshake(
    agent: &Upstream,
    path_and_query: &str,
    headers: &HeaderMap,
) -> Result<UpstreamUpgrade, WsError> {
    let mut stream = TcpStream::connect(agent.authority())
        .await
        .map_err(WsError::Connect)?;
    let _ = stream.set_nodelay(true);

    let mut request = Vec::with_capacity(1024);
    request.extend_from_slice(b"GET ");
    request.extend_from_slice(path_and_query.as_bytes());
    request.extend_from_slice(b" HTTP/1.1\r\n");
    for (name, value) in headers.iter() {
        if name == header::HOST {
            continue;
        }
        request.extend_from_slice(name.as_str().as_bytes());
        request.extend_from_slice(b": ");
        request.extend_from_slice(value.as_bytes());
        request.extend_from_slice(b"\r\n");
    }
    request.extend_from_slice(b"host: ");
    request.extend_from_slice(agent.authority().as_bytes());
    request.extend_from_slice(b"\r\n\r\n");

    stream.write_all(&request).await.map_err(WsError::Io)?;
    stream.flush().await.map_err(WsError::Io)?;

    let (status, headers, head) = read_response_head(&mut stream).await?;
    Ok(UpstreamUpgrade {
        status,
        headers,
        head,
        stream,
    })
}

/// Read and parse the HTTP response head, preserving any following bytes.
async fn read_response_head(
    stream: &mut TcpStream,
) -> Result<(u16, Vec<(String, Vec<u8>)>, Vec<u8>), WsError> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let read = stream.read(&mut chunk).await.map_err(WsError::Io)?;
        if read == 0 {
            return Err(WsError::Eof);
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.len() > MAX_HEAD_BYTES {
            return Err(WsError::HeadTooLarge);
        }

        let parsed = {
            let mut raw_headers = [httparse::EMPTY_HEADER; 96];
            let mut response = httparse::Response::new(&mut raw_headers);
            match response.parse(&buffer) {
                Ok(httparse::Status::Complete(consumed)) => {
                    let status = response.code.ok_or(WsError::Malformed)?;
                    let headers = response
                        .headers
                        .iter()
                        .map(|item| (item.name.to_owned(), item.value.to_vec()))
                        .collect::<Vec<_>>();
                    Some((consumed, status, headers))
                }
                Ok(httparse::Status::Partial) => None,
                Err(_) => return Err(WsError::Malformed),
            }
        };

        if let Some((consumed, status, headers)) = parsed {
            let head = buffer[consumed..].to_vec();
            return Ok((status, headers, head));
        }
    }
}

fn switching_protocols_response(headers: &[(String, Vec<u8>)]) -> Option<Response> {
    let mut builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
    let mut has_connection = false;
    for (name, value) in headers {
        let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_bytes(value),
        ) else {
            continue;
        };
        if name == header::CONNECTION {
            has_connection = true;
        }
        builder = builder.header(name, value);
    }
    if !has_connection {
        builder = builder.header(header::CONNECTION, "Upgrade");
    }
    builder.body(Body::empty()).ok()
}

/// Pipe the two upgraded byte streams with no frame-level work.
fn spawn_bridge(
    logs: Arc<dyn LogSink>,
    request_id: String,
    pathname: String,
    downstream: OnUpgrade,
    upstream: UpstreamUpgrade,
) {
    tokio::spawn(async move {
        let downstream: Upgraded = match downstream.await {
            Ok(upgraded) => upgraded,
            Err(_) => {
                logs.record(&LogRecord::event(
                    LogLevel::Error,
                    "agentWs.upgrade.failed",
                    Some(request_id),
                    Some(pathname),
                    Some("downstream upgrade failed".to_owned()),
                ));
                return;
            }
        };
        logs.record(&LogRecord::event(
            LogLevel::Info,
            "agentWs.upgrade.done",
            Some(request_id.clone()),
            Some(pathname.clone()),
            None,
        ));

        let UpstreamUpgrade { head, stream, .. } = upstream;
        let downstream = TokioIo::new(downstream);
        let (mut downstream_read, mut downstream_write) = tokio::io::split(downstream);
        let (mut upstream_read, mut upstream_write) = tokio::io::split(stream);

        // Bytes agent-service sent immediately after its 101 head.
        if !head.is_empty() {
            if downstream_write.write_all(&head).await.is_err() {
                return;
            }
            let _ = downstream_write.flush().await;
        }

        let client_to_agent =
            async { tokio::io::copy(&mut downstream_read, &mut upstream_write).await };
        let agent_to_client =
            async { tokio::io::copy(&mut upstream_read, &mut downstream_write).await };
        let _ = tokio::join!(client_to_agent, agent_to_client);

        logs.record(&LogRecord::event(
            LogLevel::Info,
            "agentWs.closed",
            Some(request_id),
            Some(pathname),
            None,
        ));
    });
}

fn is_websocket_upgrade(headers: &HeaderMap) -> bool {
    let upgrade = headers
        .get(header::UPGRADE)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false);
    let connection = headers
        .get(header::CONNECTION)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            value
                .split(',')
                .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
        })
        .unwrap_or(false);
    upgrade && connection
}

fn client_error(request_id: &str, message: &str) -> Response {
    json_error(StatusCode::BAD_REQUEST, request_id, message)
}

fn bad_gateway(request_id: &str, message: &str) -> Response {
    json_error(StatusCode::BAD_GATEWAY, request_id, message)
}

fn json_error(status: StatusCode, request_id: &str, message: &str) -> Response {
    let body = json!({
        "statusCode": status.as_u16(),
        "message": message,
        "requestId": request_id,
    });
    (
        status,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body.to_string(),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut map = HeaderMap::new();
        for (name, value) in pairs {
            map.insert(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        map
    }

    #[test]
    fn detects_websocket_upgrade_headers() {
        assert!(is_websocket_upgrade(&headers(&[
            ("connection", "keep-alive, Upgrade"),
            ("upgrade", "websocket"),
        ])));
        assert!(is_websocket_upgrade(&headers(&[
            ("connection", "Upgrade"),
            ("upgrade", "WebSocket"),
        ])));
        assert!(!is_websocket_upgrade(&headers(&[(
            "connection",
            "Upgrade"
        )])));
        assert!(!is_websocket_upgrade(&headers(&[("upgrade", "websocket")])));
    }

    #[test]
    fn relays_switching_protocols_headers() {
        let response = switching_protocols_response(&[
            ("Sec-WebSocket-Accept".to_owned(), b"abc".to_vec()),
            ("Upgrade".to_owned(), b"websocket".to_vec()),
        ])
        .expect("response");
        assert_eq!(response.status(), StatusCode::SWITCHING_PROTOCOLS);
        assert_eq!(
            response
                .headers()
                .get("sec-websocket-accept")
                .and_then(|value| value.to_str().ok()),
            Some("abc")
        );
        assert_eq!(
            response
                .headers()
                .get(header::CONNECTION)
                .and_then(|value| value.to_str().ok()),
            Some("Upgrade")
        );
    }
}
