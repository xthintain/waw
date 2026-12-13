//! Transparent `/api` reverse proxy.
//!
//! Route mapping matches the Node controllers (`auth-proxy.controller.ts`,
//! `agent-proxy/*.controller.ts`):
//! - `/api/auth/*` → `AUTH_SERVICE_URL` + `/auth/*`
//! - everything else under `/api` → `AGENT_SERVICE_URL` with `/api` stripped
//!
//! The request body is streamed through (no buffering), the inbound
//! `x-request-id` is preserved, and upstream responses are relayed without
//! re-encoding JSON. Uploads/present/object-storage handlers are not
//! implemented in this skeleton; they currently fall through the generic
//! proxy (documented caveat, PLAN §3.1 keeps them behind the gateway).

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderName, StatusCode};
use axum::response::{IntoResponse, Response};
use bytes::Bytes;
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::BodyExt;
use hyper_util::client::legacy::connect::HttpConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::json;

use crate::auth::RequestId;
use crate::logging::{LogLevel, LogRecord};
use crate::state::AppState;

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;
/// Streaming request body handed to the pooled client.
///
/// `axum::body::Body` itself is `Send` but not `Sync`, so the unsynchronized
/// box is the correct wrapper; using the synchronized one would require
/// `Sync` and fail to compile.
pub type ProxyBody = UnsyncBoxBody<Bytes, BoxError>;
/// Pooled HTTP/1 client shared by all proxied requests.
pub type HttpClient = Client<HttpConnector, ProxyBody>;

pub fn build_http_client() -> HttpClient {
    let client: HttpClient = Client::builder(TokioExecutor::new()).build(HttpConnector::new());
    client
}

/// `any(/api, /api/*)` handler.
pub async fn api_proxy(State(state): State<AppState>, request: Request) -> Response {
    let request_id = request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
        .unwrap_or_else(|| "unknown".to_owned());
    let pathname = request.uri().path().to_owned();

    let (parts, body) = request.into_parts();
    let Some(rest) = parts.uri.path().strip_prefix("/api") else {
        return not_found(&request_id);
    };
    let rest = if rest.is_empty() { "/" } else { rest };

    let upstream = if rest == "/auth" || rest.starts_with("/auth/") {
        &state.config.auth_service_url
    } else {
        &state.config.agent_service_url
    };

    let path_and_query = match parts.uri.query() {
        Some(query) => format!("{rest}?{query}"),
        None => rest.to_owned(),
    };
    let uri = match upstream.request_uri(&path_and_query) {
        Ok(uri) => uri,
        Err(_) => return bad_gateway(&state, &request_id, &pathname, "invalid upstream uri"),
    };

    let mut builder = Request::builder().method(parts.method.clone()).uri(uri);
    for (name, value) in parts.headers.iter() {
        if is_hop_by_hop(name)
            || name == header::HOST
            || name.as_str() == "x-request-id"
            || name.as_str() == "request-id"
        {
            continue;
        }
        builder = builder.header(name.clone(), value.clone());
    }
    builder = builder
        .header(header::HOST, upstream.authority())
        .header("x-request-id", request_id.as_str());

    let upstream_body: ProxyBody = body
        .map_err(|error| -> BoxError { Box::new(error) })
        .boxed_unsync();
    let outgoing = match builder.body(upstream_body) {
        Ok(request) => request,
        Err(_) => return bad_gateway(&state, &request_id, &pathname, "invalid upstream request"),
    };

    match state.client.request(outgoing).await {
        Ok(response) => {
            let status = response.status();
            let mut builder = Response::builder().status(status);
            for (name, value) in response.headers() {
                if is_hop_by_hop(name) {
                    continue;
                }
                builder = builder.header(name.clone(), value.clone());
            }
            match builder.body(Body::new(response.into_body())) {
                Ok(response) => response,
                Err(_) => bad_gateway(&state, &request_id, &pathname, "invalid upstream response"),
            }
        }
        Err(_) => bad_gateway(&state, &request_id, &pathname, "upstream request failed"),
    }
}

fn bad_gateway(state: &AppState, request_id: &str, pathname: &str, detail: &str) -> Response {
    state.logs.record(&LogRecord::event(
        LogLevel::Error,
        "api.proxy.failed",
        Some(request_id.to_owned()),
        Some(pathname.to_owned()),
        Some(detail.to_owned()),
    ));
    let body = json!({
        "statusCode": 502,
        "message": detail,
        "requestId": request_id,
    });
    (
        StatusCode::BAD_GATEWAY,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body.to_string(),
    )
        .into_response()
}

fn not_found(request_id: &str) -> Response {
    let body = json!({
        "statusCode": 404,
        "message": "not found",
        "requestId": request_id,
    });
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        body.to_string(),
    )
        .into_response()
}

/// RFC 7230 hop-by-hop headers that must not be forwarded by a proxy.
fn is_hop_by_hop(name: &HeaderName) -> bool {
    matches!(
        name.as_str(),
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}
