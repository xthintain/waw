//! HTTP surface for the auth service.
//!
//! Frozen endpoints (service-internal paths; the gateway maps `/api/auth/*`):
//!
//! | method | path                   | success |
//! | ------ | ---------------------- | ------- |
//! | GET    | `/health`              | 200 `{status,requestId,service:"auth-service"}` |
//! | POST   | `/auth/local/register` | 201 `AuthResult` |
//! | POST   | `/auth/local/login`    | 200 `AuthResult` |
//! | POST   | `/auth/refresh`        | 200 `AuthResult` |
//! | GET    | `/auth/me`             | 200 `{userId,email}` |
//! | GET    | `/auth/oauth/{provider}` | 200 `{message,provider}` stub |
//!
//! Error bodies reproduce the Node `AllExceptionsFilter` output exactly: the
//! Nest `HttpException.getResponse()` object is nested under `message`.
//!
//! ```json
//! {"statusCode":400,"message":{"message":"邮箱或密码错误","error":"Bad Request","statusCode":400},"requestId":"..."}
//! ```
//!
//! Request logging records the pathname only — never the query string, body,
//! headers, tokens, or passwords.

use std::sync::Arc;
use std::time::Instant;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Extension, Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde::Serialize;
use serde_json::Value;
use tower_http::cors::CorsLayer;
use uuid::Uuid;
use waw_contracts::HealthBody;

use crate::error::AuthError;
use crate::service::AuthService;

/// Fastify's default JSON body limit.
const BODY_LIMIT_BYTES: usize = 1024 * 1024;

/// Per-request id mirroring Fastify's `genReqId: () => randomUUID()`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RequestId(pub String);

/// Build the auth-service router.
pub fn router(service: Arc<AuthService>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/auth/local/register", post(register))
        .route("/auth/local/login", post(login))
        .route("/auth/refresh", post(refresh))
        .route("/auth/me", get(me))
        .route("/auth/oauth/{provider}", get(oauth))
        .layer(middleware::from_fn(request_context))
        .layer(CorsLayer::permissive())
        .layer(DefaultBodyLimit::max(BODY_LIMIT_BYTES))
        .with_state(service)
}

async fn health(Extension(RequestId(request_id)): Extension<RequestId>) -> Response {
    json_response(200, &HealthBody::auth_service(request_id))
}

async fn register(
    State(service): State<Arc<AuthService>>,
    Extension(RequestId(request_id)): Extension<RequestId>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(message) = fastify_json_body_error(&headers, &body) {
        return plain_error_response(400, message, &request_id);
    }
    let Some((email, password)) = credentials(&body) else {
        return credentials_required(&request_id);
    };
    match service.register(&email, &password).await {
        Ok(result) => json_response(201, &result),
        Err(error) => error_response(&error, &request_id),
    }
}

async fn login(
    State(service): State<Arc<AuthService>>,
    Extension(RequestId(request_id)): Extension<RequestId>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(message) = fastify_json_body_error(&headers, &body) {
        return plain_error_response(400, message, &request_id);
    }
    let Some((email, password)) = credentials(&body) else {
        return credentials_required(&request_id);
    };
    match service.local_login(&email, &password).await {
        Ok(result) => json_response(200, &result),
        Err(error) => error_response(&error, &request_id),
    }
}

async fn refresh(
    State(service): State<Arc<AuthService>>,
    Extension(RequestId(request_id)): Extension<RequestId>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(message) = fastify_json_body_error(&headers, &body) {
        return plain_error_response(400, message, &request_id);
    }
    // Missing / non-string / unparseable bodies behave like an empty token:
    // `jsonwebtoken.verify` would throw "jwt must be a string", which the
    // service maps to BAD_TOKEN "invalid token" (401).
    let token = refresh_token(&body).unwrap_or_default();
    match service.refresh(&token).await {
        Ok(result) => json_response(200, &result),
        Err(error) => error_response(&error, &request_id),
    }
}

async fn me(
    State(service): State<Arc<AuthService>>,
    Extension(RequestId(request_id)): Extension<RequestId>,
    headers: HeaderMap,
) -> Response {
    let Some(token) = bearer_token(&headers) else {
        return error_response(&AuthError::bad_token("missing bearer token"), &request_id);
    };
    match service.verify_access(token) {
        Ok(identity) => json_response(
            200,
            &MeResponse {
                user_id: identity.sub,
                email: identity.email,
            },
        ),
        Err(error) => error_response(&error, &request_id),
    }
}

async fn oauth(State(service): State<Arc<AuthService>>, Path(provider): Path<String>) -> Response {
    // The Node controller catches the honest-stub error and returns it with
    // HTTP 200: { message, provider }.
    match service.oauth_login(&provider) {
        Ok(result) => json_response(200, &result),
        Err(error) => json_response(
            200,
            &OauthStub {
                message: error.message,
                provider,
            },
        ),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MeResponse {
    user_id: String,
    email: String,
}

#[derive(Serialize)]
struct OauthStub {
    message: String,
    provider: String,
}

/// The nested `HttpException.getResponse()` payload.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExceptionMessage<'a> {
    message: &'a str,
    error: &'static str,
    status_code: u16,
}

/// The body written by `AllExceptionsFilter`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ErrorBody<'a> {
    status_code: u16,
    message: ExceptionMessage<'a>,
    request_id: &'a str,
}

fn error_response(error: &AuthError, request_id: &str) -> Response {
    let status = error.status_code();
    json_response(
        status,
        &ErrorBody {
            status_code: status,
            message: ExceptionMessage {
                message: &error.message,
                error: error.error_label(),
                status_code: status,
            },
            request_id,
        },
    )
}

fn credentials_required(request_id: &str) -> Response {
    error_response(
        &AuthError::invalid_credentials("email and password are required"),
        request_id,
    )
}

/// Fastify parse errors are surfaced by `AllExceptionsFilter` as a **string**
/// `message`, not the nested Nest exception object. Match that shape exactly.
fn plain_error_response(status: u16, message: &str, request_id: &str) -> Response {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct PlainErrorBody<'a> {
        status_code: u16,
        message: &'a str,
        request_id: &'a str,
    }

    json_response(
        status,
        &PlainErrorBody {
            status_code: status,
            message,
            request_id,
        },
    )
}

/// The two Fastify JSON-parser failures that Node's error filter exposes.
fn fastify_json_body_error(headers: &HeaderMap, body: &[u8]) -> Option<&'static str> {
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if !content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .eq_ignore_ascii_case("application/json")
    {
        return None;
    }
    if body.iter().all(u8::is_ascii_whitespace) {
        return Some("Body cannot be empty when content-type is set to 'application/json'");
    }
    if serde_json::from_slice::<Value>(body).is_err() {
        return Some("Body is not valid JSON but content-type is set to 'application/json'");
    }
    None
}

fn credentials(body: &[u8]) -> Option<(String, String)> {
    let value: Value = serde_json::from_slice(body).ok()?;
    let email = value.get("email")?.as_str()?.to_owned();
    let password = value.get("password")?.as_str()?.to_owned();
    Some((email, password))
}

fn refresh_token(body: &[u8]) -> Option<String> {
    let value: Value = serde_json::from_slice(body).ok()?;
    value.get("refreshToken")?.as_str().map(str::to_owned)
}

fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
}

fn json_response<T: Serialize>(status: u16, body: &T) -> Response {
    let Ok(bytes) = serde_json::to_vec(body) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let mut response = Response::new(axum::body::Body::from(bytes));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json; charset=utf-8"),
    );
    response
}

/// Attach a per-request UUID and log method + pathname + status only.
async fn request_context(mut request: Request, next: Next) -> Response {
    let method = request.method().clone();
    // `uri().path()` excludes the query string; `?token=` never reaches logs.
    let path = request.uri().path().to_owned();
    let request_id = Uuid::new_v4().to_string();
    request
        .extensions_mut()
        .insert(RequestId(request_id.clone()));

    let started = Instant::now();
    let mut response = next.run(request).await;
    if let Ok(value) = HeaderValue::from_str(&request_id) {
        response.headers_mut().insert("x-request-id", value);
    }
    tracing::info!(
        event = "auth.request",
        method = %method,
        path = %path,
        status = response.status().as_u16(),
        ms = started.elapsed().as_millis() as u64,
        "request"
    );
    response
}
