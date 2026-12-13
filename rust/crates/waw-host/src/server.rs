//! HTTP router and process entry point.
//!
//! Only the skeleton routes exist: `GET /health`, `GET /tools`,
//! `GET /events`, and `POST /shutdown`. The route table is matched manually
//! (like `tui/src/host/http-host.ts`) so trailing slashes normalize the same
//! way and every answer — refusals included — carries CORS headers.
//!
//! `POST /shutdown` is loopback-only and needs
//! `into_make_service_with_connect_info::<SocketAddr>()`; without peer
//! information it refuses rather than guessing. Graceful shutdown closes the
//! listener, and every SSE stream watches the same signal so `serve` can
//! finish instead of waiting for an event stream that never ends.

use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::body::{Body, Bytes};
use axum::extract::{ConnectInfo, Request, State};
use axum::http::header::{CACHE_CONTROL, CONNECTION, CONTENT_TYPE, ORIGIN};
use axum::http::StatusCode;
use axum::response::Response;
use axum::Router;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, watch};
use tokio_stream::wrappers::ReceiverStream;

use crate::config::HostConfig;
use crate::cors;
use crate::event_hub::{EventHub, EventHubOptions, LiveFrame};
use crate::identity::{HostHealth, HostIdentity};
use crate::shutdown;
use crate::sse;
use crate::tools::{EmptyInventory, ToolInventory};

/// Shared state behind every route and SSE stream.
#[derive(Clone)]
pub struct HostState {
    hub: EventHub,
    identity: HostIdentity,
    inventory: Arc<dyn ToolInventory>,
    shutdown_tx: watch::Sender<bool>,
    allowed_origins: Arc<Vec<String>>,
}

impl HostState {
    pub fn new(identity: HostIdentity) -> Self {
        let (shutdown_tx, _receiver) = shutdown::channel();
        Self {
            hub: EventHub::new(),
            identity,
            inventory: Arc::new(EmptyInventory),
            shutdown_tx,
            allowed_origins: Arc::new(Vec::new()),
        }
    }

    pub fn with_hub(mut self, hub: EventHub) -> Self {
        self.hub = hub;
        self
    }

    pub fn with_inventory(mut self, inventory: Arc<dyn ToolInventory>) -> Self {
        self.inventory = inventory;
        self
    }

    /// Extra exact origins allowed by `WAW_TUI_ALLOWED_ORIGINS`.
    pub fn with_allowed_origins(mut self, origins: Vec<String>) -> Self {
        self.allowed_origins = Arc::new(origins);
        self
    }

    pub fn hub(&self) -> &EventHub {
        &self.hub
    }

    pub fn identity(&self) -> &HostIdentity {
        &self.identity
    }

    pub fn shutdown_receiver(&self) -> watch::Receiver<bool> {
        self.shutdown_tx.subscribe()
    }

    pub fn request_shutdown(&self) {
        shutdown::request(&self.shutdown_tx);
    }

    pub fn is_shutting_down(&self) -> bool {
        *self.shutdown_tx.borrow()
    }
}

/// Build the skeleton router.
pub fn build_router(state: HostState) -> Router {
    Router::new().fallback(handle).with_state(state)
}

async fn handle(State(state): State<HostState>, request: Request) -> Response {
    let origin_header = request
        .headers()
        .get(ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let origin = origin_header.as_deref();
    if let Some(origin) = origin {
        if !cors::is_allowed_origin(origin, &state.allowed_origins) {
            return json_response(
                StatusCode::FORBIDDEN,
                json!({"ok": false, "message": "origin not allowed"}),
                Some(origin),
            );
        }
    }

    if request.method() == axum::http::Method::OPTIONS {
        return empty_response(StatusCode::NO_CONTENT, origin);
    }

    let path = normalize_path(request.uri().path());
    match (request.method().as_str(), path.as_str()) {
        ("GET", "/health") => {
            let body = HostHealth::from_identity(&state.identity);
            let text = serde_json::to_string(&body).unwrap_or_default();
            json_text(StatusCode::OK, text, origin, Some(("connection", "close")))
        }
        ("GET", "/tools") => {
            let entries = state.inventory.entries();
            json_response(StatusCode::OK, json!({ "tools": entries }), origin)
        }
        ("GET", "/events") => events_response(state, request, origin).await,
        ("POST", "/shutdown") => {
            // `into_make_service_with_connect_info` inserts the peer address;
            // served without it, `/shutdown` refuses instead of guessing.
            let peer = request
                .extensions()
                .get::<ConnectInfo<SocketAddr>>()
                .map(|info| info.0);
            shutdown_response(&state, peer, origin)
        }
        _ => json_response(
            StatusCode::NOT_FOUND,
            json!({"ok": false, "message": format!("not found: {path}")}),
            origin,
        ),
    }
}

fn shutdown_response(
    state: &HostState,
    peer: Option<SocketAddr>,
    origin: Option<&str>,
) -> Response {
    if !peer.map(is_loopback).unwrap_or(false) {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({"ok": false, "message": "loopback only"}),
            origin,
        );
    }
    // Answer first, then trip the signal: Node schedules the stop 20 ms later
    // so the 202 is on the wire before the process starts disposing.
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(20)).await;
        state.request_shutdown();
    });
    json_response(
        StatusCode::ACCEPTED,
        json!({"ok": true, "stopping": true}),
        origin,
    )
}

async fn events_response(state: HostState, request: Request, origin: Option<&str>) -> Response {
    let header_id = request
        .headers()
        .get(sse::LAST_EVENT_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let after_query = sse::query_param(request.uri().query(), "after");
    let after = sse::resolve_after(
        header_id.as_deref(),
        after_query.as_deref(),
        state.hub.latest_seq(),
    );
    // Bootstrap fields, replay, and the live receiver share one snapshot.
    let mut snapshot = state.hub.snapshot(after);

    let start = sse::ephemeral_frame(&sse::bootstrap_start(
        &state.identity,
        snapshot.latest,
        snapshot.oldest,
        snapshot.gap,
    ));
    let done = sse::ephemeral_frame(&sse::bootstrap_done(&state.identity));
    let mut shutdown_rx = state.shutdown_receiver();
    let (sender, receiver) = mpsc::channel::<Result<Bytes, Infallible>>(64);

    tokio::spawn(async move {
        if send(&sender, start).await.is_err() || send(&sender, done).await.is_err() {
            return;
        }
        for frame in snapshot.replay {
            if send(&sender, sse::buffered_frame(&frame)).await.is_err() {
                return;
            }
        }
        loop {
            tokio::select! {
                _ = shutdown::wait(&mut shutdown_rx) => break,
                _ = sender.closed() => break,
                received = snapshot.receiver.recv() => match received {
                    Ok(LiveFrame::Buffered(frame)) => {
                        if send(&sender, sse::buffered_frame(&frame)).await.is_err() {
                            break;
                        }
                    }
                    Ok(LiveFrame::Ephemeral(event)) => {
                        if send(&sender, sse::ephemeral_frame(&event)).await.is_err() {
                            break;
                        }
                    }
                    // A lagging receiver missed frames; ending the stream makes
                    // the client reconnect and replay from the ring instead of
                    // silently rendering a hole.
                    Err(_) => break,
                },
            }
        }
    });

    let mut response = Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, "text/event-stream; charset=utf-8")
        .header(CACHE_CONTROL, "no-cache, no-transform")
        .header(CONNECTION, "keep-alive")
        .body(Body::from_stream(ReceiverStream::new(receiver)))
        .expect("static SSE response");
    cors::apply(response.headers_mut(), origin);
    response
}

async fn send(sender: &mpsc::Sender<Result<Bytes, Infallible>>, text: String) -> Result<(), ()> {
    sender.send(Ok(Bytes::from(text))).await.map_err(|_| ())
}

fn json_response(status: StatusCode, body: Value, origin: Option<&str>) -> Response {
    let text = serde_json::to_string(&body).unwrap_or_else(|_| "{}".to_owned());
    json_text(status, text, origin, None)
}

fn json_text(
    status: StatusCode,
    body: String,
    origin: Option<&str>,
    extra_header: Option<(&'static str, &'static str)>,
) -> Response {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json; charset=utf-8");
    if let Some((name, value)) = extra_header {
        builder = builder.header(name, value);
    }
    let mut response = builder
        .body(Body::from(body))
        .expect("static JSON response");
    cors::apply(response.headers_mut(), origin);
    response
}

fn empty_response(status: StatusCode, origin: Option<&str>) -> Response {
    let mut response = Response::builder()
        .status(status)
        .body(Body::empty())
        .expect("static empty response");
    cors::apply(response.headers_mut(), origin);
    response
}

/// Node strips trailing slashes and maps the empty path to `/`.
fn normalize_path(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    if trimmed.is_empty() {
        "/".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn is_loopback(address: SocketAddr) -> bool {
    match address.ip() {
        IpAddr::V4(ip) => ip.is_loopback(),
        IpAddr::V6(ip) => {
            ip.is_loopback() || ip.to_ipv4_mapped().map(|v4| v4.is_loopback()) == Some(true)
        }
    }
}

/// Broadcast an ephemeral `host` ping every `every` until shutdown.
pub fn spawn_ping(state: HostState, every: Duration) -> tokio::task::JoinHandle<()> {
    let every = every.max(Duration::from_millis(1));
    tokio::spawn(async move {
        let start = tokio::time::Instant::now() + every;
        let mut ticker = tokio::time::interval_at(start, every);
        let mut shutdown_rx = state.shutdown_receiver();
        loop {
            tokio::select! {
                _ = shutdown::wait(&mut shutdown_rx) => return,
                _ = ticker.tick() => {
                    state.hub.broadcast_ephemeral(sse::ping(&state.identity));
                }
            }
        }
    })
}

/// Run the host until a stop is requested (signal or `POST /shutdown`).
///
/// The binary is the only caller; tests build the router themselves and bind
/// `127.0.0.1:0`.
pub async fn run(config: HostConfig) -> std::io::Result<()> {
    let listener = TcpListener::bind(config.bind_spec()).await?;
    let address = listener.local_addr()?;
    let state = HostState::new(HostIdentity::system())
        .with_hub(EventHub::with_options(EventHubOptions {
            capacity: config.buffer_capacity,
            coalesce: Duration::from_millis(config.coalesce_ms),
        }))
        .with_allowed_origins(cors::parse_allowed_origins(
            std::env::var("WAW_TUI_ALLOWED_ORIGINS").ok().as_deref(),
        ));
    let _ping = spawn_ping(state.clone(), config.ping_interval);
    eprintln!("[tui-host] listening http://{address}");

    let mut shutdown_rx = state.shutdown_receiver();
    let signal_state = state.clone();
    let graceful = async move {
        tokio::select! {
            _ = shutdown::wait(&mut shutdown_rx) => {}
            _ = tokio::signal::ctrl_c() => signal_state.request_shutdown(),
            _ = terminate_signal() => signal_state.request_shutdown(),
        }
    };

    axum::serve(
        listener,
        build_router(state).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(graceful)
    .await
}

async fn terminate_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(_) => std::future::pending::<()>().await,
        }
    }
    #[cfg(not(unix))]
    {
        std::future::pending::<()>().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trailing_slashes_normalize_like_the_node_router() {
        assert_eq!(normalize_path("/"), "/");
        assert_eq!(normalize_path(""), "/");
        assert_eq!(normalize_path("///"), "/");
        assert_eq!(normalize_path("/health/"), "/health");
        assert_eq!(normalize_path("/nope//"), "/nope");
    }

    #[test]
    fn loopback_includes_v4_mapped_v6() {
        assert!(is_loopback("127.0.0.1:1".parse().expect("v4")));
        assert!(is_loopback("[::1]:1".parse().expect("v6")));
        assert!(is_loopback("[::ffff:127.0.0.1]:1".parse().expect("mapped")));
        assert!(!is_loopback("192.168.1.2:1".parse().expect("remote")));
    }
}
