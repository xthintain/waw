#![allow(dead_code)]

//! Shared test harness: an ephemeral HTTP server on `127.0.0.1:0`, a small
//! hyper client, and an incremental SSE reader. Nothing binds port 5191.

use std::net::SocketAddr;
use std::time::Duration;

use axum::body::Bytes;
use axum::http::{HeaderMap, Method, Request as HttpRequest, StatusCode};
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::Value;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use waw_host::{build_router, shutdown, HostIdentity, HostState};

pub const TEST_PID: u32 = 4242;
pub const TEST_INSTANCE: &str = "4242-1793794344315";

pub fn test_identity() -> HostIdentity {
    HostIdentity::new(TEST_PID, TEST_INSTANCE)
}

pub fn test_state() -> HostState {
    HostState::new(test_identity())
}

pub struct TestHost {
    pub addr: SocketAddr,
    pub state: HostState,
    handle: Option<JoinHandle<()>>,
}

impl Drop for TestHost {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take() {
            handle.abort();
        }
    }
}

impl TestHost {
    /// Request shutdown and wait for the accept loop to finish.
    pub async fn join(mut self) -> bool {
        self.state.request_shutdown();
        let handle = self.handle.take().expect("server handle");
        tokio::time::timeout(Duration::from_secs(2), handle)
            .await
            .expect("server must stop")
            .is_ok()
    }
}

/// Serve `state` on an ephemeral loopback port with graceful shutdown wired to
/// the same signal `/shutdown` and the SSE streams watch.
pub async fn spawn(state: HostState) -> TestHost {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind test host");
    let addr = listener.local_addr().expect("test host addr");
    let mut shutdown_rx = state.shutdown_receiver();
    let server_state = state.clone();
    let handle = tokio::spawn(async move {
        let service =
            build_router(server_state).into_make_service_with_connect_info::<SocketAddr>();
        let _ = axum::serve(listener, service)
            .with_graceful_shutdown(async move { shutdown::wait(&mut shutdown_rx).await })
            .await;
    });
    TestHost {
        addr,
        state,
        handle: Some(handle),
    }
}

pub struct TestResponse {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

impl TestResponse {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).expect("response is JSON")
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
}

fn client() -> Client<HttpConnector, Full<Bytes>> {
    Client::builder(TokioExecutor::new()).build(HttpConnector::new())
}

async fn send(
    addr: SocketAddr,
    method: Method,
    path_and_query: &str,
    headers: &[(&str, &str)],
    body: Option<Vec<u8>>,
) -> hyper::Response<hyper::body::Incoming> {
    let mut builder = HttpRequest::builder()
        .method(method)
        .uri(format!("http://{addr}{path_and_query}"));
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder
        .body(Full::new(Bytes::from(body.unwrap_or_default())))
        .expect("request");
    client().request(request).await.expect("request completed")
}

pub async fn request(
    addr: SocketAddr,
    method: Method,
    path_and_query: &str,
    headers: &[(&str, &str)],
    body: Option<Vec<u8>>,
) -> TestResponse {
    let response = send(addr, method, path_and_query, headers, body).await;
    let status = response.status();
    let headers = response.headers().clone();
    let body = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes()
        .to_vec();
    TestResponse {
        status,
        headers,
        body,
    }
}

pub async fn get(addr: SocketAddr, path_and_query: &str) -> TestResponse {
    request(addr, Method::GET, path_and_query, &[], None).await
}

/// Open an SSE response; the body is read incrementally by [`SseConnection`].
pub async fn open_sse(
    addr: SocketAddr,
    path_and_query: &str,
    headers: &[(&str, &str)],
) -> SseConnection {
    let response = send(addr, Method::GET, path_and_query, headers, None).await;
    assert_eq!(response.status(), StatusCode::OK, "SSE status");
    SseConnection {
        body: response.into_body(),
        buffer: Vec::new(),
    }
}

pub struct SseEvent {
    pub id: Option<u64>,
    /// Raw `data:` line(s), joined — the tests parse it as JSON.
    pub data: String,
}

impl SseEvent {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.data).expect("SSE data is JSON")
    }
}

pub struct SseConnection {
    body: hyper::body::Incoming,
    buffer: Vec<u8>,
}

impl SseConnection {
    /// Next complete `\n\n`-terminated SSE event, or `None` at EOF.
    pub async fn next(&mut self) -> Option<SseEvent> {
        loop {
            if let Some(index) = find(&self.buffer, b"\n\n") {
                let block: Vec<u8> = self.buffer.drain(..index + 2).collect();
                return parse_event(&block[..index]);
            }
            let frame = self.body.frame().await?;
            let frame = frame.ok()?;
            if let Some(data) = frame.data_ref() {
                self.buffer.extend_from_slice(data);
            }
        }
    }
}

/// Read one event with a deadline; a timeout is a test failure, not a hang.
pub async fn next_event(connection: &mut SseConnection) -> SseEvent {
    tokio::time::timeout(Duration::from_secs(3), connection.next())
        .await
        .expect("SSE frame timed out")
        .expect("SSE stream ended")
}

fn parse_event(block: &[u8]) -> Option<SseEvent> {
    let text = std::str::from_utf8(block).ok()?;
    let mut id = None;
    let mut data = String::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("id: ") {
            id = rest.trim().parse::<u64>().ok();
        } else if let Some(rest) = line.strip_prefix("data: ") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(rest);
        }
    }
    if data.is_empty() {
        return None;
    }
    Some(SseEvent { id, data })
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}
