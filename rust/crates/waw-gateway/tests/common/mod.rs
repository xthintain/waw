#![allow(dead_code)]

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::{Request as IncomingRequest, State};
use axum::http::{HeaderMap, Method, Request as HttpRequest, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use base64::Engine;
use bytes::Bytes;
use hmac::{Hmac, Mac};
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::{json, Value};
use sha2::Sha256;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use waw_gateway::config::{GatewayConfig, Upstream, DEFAULT_BODY_LIMIT_BYTES};
use waw_gateway::logging::{CaptureSink, LogSink};
use waw_gateway::{build_router, AppState};

pub const TEST_SECRET: &str = "gateway-test-secret";

// ---------------------------------------------------------------------------
// Gateway process
// ---------------------------------------------------------------------------

pub struct TestGateway {
    pub addr: SocketAddr,
    pub logs: Arc<CaptureSink>,
    handle: JoinHandle<()>,
}

impl Drop for TestGateway {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

impl TestGateway {
    pub fn ws_url(&self, path_and_query: &str) -> String {
        format!("ws://{}{}", self.addr, path_and_query)
    }

    pub fn http_url(&self, path_and_query: &str) -> String {
        format!("http://{}{}", self.addr, path_and_query)
    }
}

pub async fn spawn_gateway_for(agent: SocketAddr, auth: SocketAddr) -> TestGateway {
    spawn_gateway_with_config(base_config(agent, auth, None)).await
}

pub async fn spawn_gateway_with_config(config: GatewayConfig) -> TestGateway {
    let logs = Arc::new(CaptureSink::new());
    spawn_gateway_with_logs(config, logs).await
}

pub async fn spawn_gateway_with_logs(config: GatewayConfig, logs: Arc<CaptureSink>) -> TestGateway {
    let sink: Arc<dyn LogSink> = logs.clone();
    let state = AppState::new(config, sink);
    let router = build_router(state);
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind gateway");
    let addr = listener.local_addr().expect("gateway addr");
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    TestGateway { addr, logs, handle }
}

pub fn base_config(
    agent: SocketAddr,
    auth: SocketAddr,
    web_dist: Option<PathBuf>,
) -> GatewayConfig {
    GatewayConfig {
        bind: "127.0.0.1:0".parse().expect("bind addr"),
        agent_service_url: Upstream::parse("AGENT_SERVICE_URL", &format!("http://{agent}"))
            .expect("agent upstream"),
        auth_service_url: Upstream::parse("AUTH_SERVICE_URL", &format!("http://{auth}"))
            .expect("auth upstream"),
        jwt_secret: TEST_SECRET.to_owned(),
        web_dist,
        body_limit_bytes: DEFAULT_BODY_LIMIT_BYTES,
        cors_permissive: true,
        ws_handshake_timeout: Duration::from_secs(5),
    }
}

/// Reserve an address for a service the test never calls.
pub async fn unused_addr() -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    listener.local_addr().expect("addr")
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn now_seconds() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs_f64()
}

pub fn sign_with_header(secret: &str, header: Value, claims: Value) -> String {
    let header_b64 = b64(header.to_string().as_bytes());
    let payload_b64 = b64(claims.to_string().as_bytes());
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(format!("{header_b64}.{payload_b64}").as_bytes());
    let signature = b64(&mac.finalize().into_bytes());
    format!("{header_b64}.{payload_b64}.{signature}")
}

pub fn claims(sub: &str, email: &str, token_type: &str, expires_in: f64) -> Value {
    let now = now_seconds();
    json!({
        "sub": sub,
        "email": email,
        "type": token_type,
        "jti": "test-jti",
        "iat": now,
        "exp": now + expires_in,
    })
}

pub fn access_token(secret: &str, sub: &str, email: &str) -> String {
    sign_with_header(
        secret,
        json!({"alg": "HS256", "typ": "JWT"}),
        claims(sub, email, "access", 3600.0),
    )
}

pub fn expired_access_token(secret: &str, sub: &str, email: &str) -> String {
    sign_with_header(
        secret,
        json!({"alg": "HS256", "typ": "JWT"}),
        claims(sub, email, "access", -10.0),
    )
}

pub fn refresh_token(secret: &str, sub: &str, email: &str) -> String {
    sign_with_header(
        secret,
        json!({"alg": "HS256", "typ": "JWT"}),
        claims(sub, email, "refresh", 3600.0),
    )
}

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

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

pub async fn http_request(
    addr: SocketAddr,
    method: Method,
    path_and_query: &str,
    headers: &[(&str, &str)],
    body: Option<Vec<u8>>,
) -> TestResponse {
    let client: Client<HttpConnector, Full<Bytes>> =
        Client::builder(TokioExecutor::new()).build(HttpConnector::new());
    let uri: axum::http::Uri = format!("http://{addr}{path_and_query}")
        .parse()
        .expect("request uri");
    let mut builder = HttpRequest::builder().method(method).uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder
        .body(Full::new(Bytes::from(body.unwrap_or_default())))
        .expect("request");
    let response = client.request(request).await.expect("request completed");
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

pub async fn http_get(addr: SocketAddr, path_and_query: &str) -> TestResponse {
    http_request(addr, Method::GET, path_and_query, &[], None).await
}

// ---------------------------------------------------------------------------
// Fake HTTP upstream
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct SeenRequest {
    pub method: String,
    pub path: String,
    pub query: Option<String>,
    pub headers: HeaderMap,
    pub body: Vec<u8>,
}

#[derive(Clone, Default)]
pub struct RecordedRequests(Arc<Mutex<Vec<SeenRequest>>>);

impl RecordedRequests {
    pub fn all(&self) -> Vec<SeenRequest> {
        self.0.lock().expect("recorded mutex").clone()
    }

    pub fn last(&self) -> Option<SeenRequest> {
        self.0.lock().expect("recorded mutex").last().cloned()
    }

    pub fn len(&self) -> usize {
        self.0.lock().expect("recorded mutex").len()
    }

    pub fn clear(&self) {
        self.0.lock().expect("recorded mutex").clear();
    }
}

#[derive(Clone)]
struct FakeUpstreamState {
    recorded: RecordedRequests,
    status: StatusCode,
    response: Value,
}

async fn fake_upstream_handler(
    State(state): State<FakeUpstreamState>,
    request: IncomingRequest,
) -> Response {
    let method = request.method().to_string();
    let path = request.uri().path().to_owned();
    let query = request.uri().query().map(str::to_owned);
    let headers = request.headers().clone();
    let body = request
        .into_body()
        .collect()
        .await
        .expect("upstream body")
        .to_bytes()
        .to_vec();
    state
        .recorded
        .0
        .lock()
        .expect("recorded mutex")
        .push(SeenRequest {
            method,
            path,
            query,
            headers,
            body,
        });
    (state.status, axum::Json(state.response)).into_response()
}

pub struct FakeUpstream {
    pub addr: SocketAddr,
    pub recorded: RecordedRequests,
    handle: JoinHandle<()>,
}

impl Drop for FakeUpstream {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

pub async fn spawn_upstream(status: StatusCode) -> FakeUpstream {
    spawn_upstream_with_response(status, json!({"ok": true})).await
}

pub async fn spawn_upstream_with_response(status: StatusCode, response: Value) -> FakeUpstream {
    let recorded = RecordedRequests::default();
    let state = FakeUpstreamState {
        recorded: recorded.clone(),
        status,
        response,
    };
    let router = Router::new()
        .fallback(any(fake_upstream_handler))
        .with_state(state);
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind upstream");
    let addr = listener.local_addr().expect("upstream addr");
    let handle = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    FakeUpstream {
        addr,
        recorded,
        handle,
    }
}

// ---------------------------------------------------------------------------
// Header helpers
// ---------------------------------------------------------------------------

pub fn header_value<'a>(seen: &'a SeenRequest, name: &str) -> Option<&'a str> {
    seen.headers.get(name).and_then(|value| value.to_str().ok())
}
