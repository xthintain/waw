//! HTTP conformance: status codes, success bodies, nested error bodies, and
//! pathname-only logging.

mod support;

use std::io;
use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use support::{
    config_with_oauth, service_with, test_config, FixedClock, MemoryStore, NODE_HASH_PASSWORD1,
    PASSWORD,
};
use tower::ServiceExt;
use waw_auth::api;

const T0: i64 = 1_700_000_000;

fn app(store: Arc<MemoryStore>) -> Router {
    let service = service_with(test_config(), store, Arc::new(FixedClock(T0)));
    api::router(Arc::new(service))
}

async fn call(
    app: &Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    bearer: Option<&str>,
) -> (StatusCode, HeaderMap, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    let payload = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Bytes::from(serde_json::to_vec(&value).expect("serialize request body"))
        }
        None => Bytes::new(),
    };
    if let Some(token) = bearer {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let request = builder.body(Body::from(payload)).expect("request");
    let response = app.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).expect("JSON response")
    };
    (status, headers, value)
}

async fn call_raw(
    app: &Router,
    method: Method,
    uri: &str,
    content_type: Option<&str>,
    payload: &[u8],
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(uri);
    if let Some(value) = content_type {
        builder = builder.header(header::CONTENT_TYPE, value);
    }
    let request = builder.body(Body::from(payload.to_vec())).expect("request");
    let response = app.clone().oneshot(request).await.expect("response");
    let status = response.status();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).expect("JSON response")
    };
    (status, value)
}

#[track_caller]
fn assert_nested_error(
    status: StatusCode,
    body: &Value,
    expected_status: u16,
    expected_message: &str,
    expected_error_label: &str,
) {
    assert_eq!(status, StatusCode::from_u16(expected_status).unwrap());
    assert_eq!(body["statusCode"], expected_status);
    assert_eq!(body["message"]["statusCode"], expected_status);
    assert_eq!(body["message"]["message"], expected_message);
    assert_eq!(body["message"]["error"], expected_error_label);
    assert!(
        body["requestId"]
            .as_str()
            .is_some_and(|request_id| !request_id.is_empty()),
        "requestId missing: {body}"
    );
}

async fn login_tokens(app: &Router) -> (String, String) {
    let (status, _, body) = call(
        app,
        Method::POST,
        "/auth/local/login",
        Some(json!({"email": "api@example.com", "password": PASSWORD})),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "login failed: {body}");
    (
        body["accessToken"].as_str().expect("access").to_owned(),
        body["refreshToken"].as_str().expect("refresh").to_owned(),
    )
}

#[tokio::test]
async fn health_body_matches_the_frozen_fixture() {
    let app = app(MemoryStore::new());
    let (status, headers, body) = call(&app, Method::GET, "/health", None, None).await;

    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["service"], "auth-service");
    let request_id = body["requestId"].as_str().expect("requestId");
    assert!(!request_id.is_empty());
    // The response header carries the same id the body reports.
    assert_eq!(
        headers
            .get("x-request-id")
            .and_then(|value| value.to_str().ok()),
        Some(request_id)
    );
}

#[tokio::test]
async fn register_returns_201_then_409_on_duplicate() {
    let app = app(MemoryStore::new());
    let (status, headers, body) = call(
        &app,
        Method::POST,
        "/auth/local/register",
        Some(json!({"email": "Api@Example.com", "password": PASSWORD})),
        None,
    )
    .await;

    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(
        headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
        Some("application/json; charset=utf-8")
    );
    assert_eq!(body["email"], "api@example.com");
    assert!(body["userId"]
        .as_str()
        .is_some_and(|id| id.starts_with('u')));
    assert_eq!(
        body["accessToken"]
            .as_str()
            .map(|token| token.split('.').count()),
        Some(3)
    );
    assert_eq!(
        body["refreshToken"]
            .as_str()
            .map(|token| token.split('.').count()),
        Some(3)
    );

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/register",
        Some(json!({"email": "api@example.com", "password": PASSWORD})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 409, "该邮箱已注册", "Conflict");
}

#[tokio::test]
async fn register_validation_matches_node_bodies() {
    let app = app(MemoryStore::new());

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/register",
        Some(json!({"email": "a@b.co"})),
        None,
    )
    .await;
    assert_nested_error(
        status,
        &body,
        400,
        "email and password are required",
        "Bad Request",
    );

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/register",
        Some(json!({"email": "a@b.co", "password": "short"})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 400, "密码至少 8 位", "Bad Request");

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/register",
        Some(json!({"email": "not-an-email", "password": PASSWORD})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 400, "邮箱格式不正确", "Bad Request");
}

#[tokio::test]
async fn login_success_and_uniform_failure() {
    let store = MemoryStore::new();
    store.insert("api@example.com", Some(NODE_HASH_PASSWORD1), None);
    let app = app(store);

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/login",
        Some(json!({"email": "API@example.com", "password": PASSWORD})),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["email"], "api@example.com");

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/login",
        Some(json!({"email": "api@example.com", "password": "wrong-password"})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 400, "邮箱或密码错误", "Bad Request");

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/local/login",
        Some(json!({"email": "ghost@example.com", "password": PASSWORD})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 400, "邮箱或密码错误", "Bad Request");
}

#[tokio::test]
async fn refresh_rotates_and_rejects_replay_and_wrong_types() {
    let store = MemoryStore::new();
    store.insert("api@example.com", Some(NODE_HASH_PASSWORD1), None);
    let app = app(store);
    let (access, refresh) = login_tokens(&app).await;

    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/refresh",
        Some(json!({"refreshToken": refresh})),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "refresh failed: {body}");
    let rotated = body["refreshToken"].as_str().expect("rotated").to_owned();
    assert_ne!(rotated, refresh);

    // Replay of the pre-rotation token.
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/refresh",
        Some(json!({"refreshToken": refresh})),
        None,
    )
    .await;
    assert_nested_error(status, &body, 401, "refresh token mismatch", "Unauthorized");

    // Access token presented to /auth/refresh.
    let (status, _, body) = call(
        &app,
        Method::POST,
        "/auth/refresh",
        Some(json!({"refreshToken": access})),
        None,
    )
    .await;
    assert_nested_error(
        status,
        &body,
        401,
        "expected refresh, got access",
        "Unauthorized",
    );

    // Missing token field behaves like an empty token.
    let (status, _, body) = call(&app, Method::POST, "/auth/refresh", Some(json!({})), None).await;
    assert_nested_error(status, &body, 401, "invalid token", "Unauthorized");

    // The rotated token remains usable.
    let (status, _, _) = call(
        &app,
        Method::POST,
        "/auth/refresh",
        Some(json!({"refreshToken": rotated})),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn me_requires_a_bearer_access_token() {
    let store = MemoryStore::new();
    store.insert("api@example.com", Some(NODE_HASH_PASSWORD1), None);
    let app = app(store);
    let (access, refresh) = login_tokens(&app).await;

    let (status, _, body) = call(&app, Method::GET, "/auth/me", None, Some(&access)).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["userId"]
        .as_str()
        .is_some_and(|id| id.starts_with('u')));
    assert_eq!(body["email"], "api@example.com");

    let (status, _, body) = call(&app, Method::GET, "/auth/me", None, None).await;
    assert_nested_error(status, &body, 401, "missing bearer token", "Unauthorized");

    let (status, _, body) = call(&app, Method::GET, "/auth/me", None, Some("garbage")).await;
    assert_nested_error(status, &body, 401, "invalid token", "Unauthorized");

    let (status, _, body) = call(&app, Method::GET, "/auth/me", None, Some(&refresh)).await;
    assert_nested_error(
        status,
        &body,
        401,
        "expected access, got refresh",
        "Unauthorized",
    );
}

#[tokio::test]
async fn oauth_stub_returns_200_with_the_honest_message() {
    let app = app(MemoryStore::new());
    let (status, _, body) = call(&app, Method::GET, "/auth/oauth/google", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider"], "google");
    assert_eq!(
        body["message"],
        "OAuth provider \"google\" 未配置（在 .env 填写 OAUTH_GOOGLE_CLIENT_ID/SECRET 后接入）"
    );

    let service = service_with(
        config_with_oauth(&["github"]),
        MemoryStore::new(),
        Arc::new(FixedClock(T0)),
    );
    let app = api::router(Arc::new(service));
    let (status, _, body) = call(&app, Method::GET, "/auth/oauth/github", None, None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["provider"], "github");
    assert_eq!(
        body["message"],
        "OAuth github 策略待接入（passport-oauth2 流程）"
    );
}

#[tokio::test]
async fn fastify_json_parser_errors_use_a_plain_message() {
    let app = app(MemoryStore::new());
    for path in ["/auth/local/register", "/auth/local/login", "/auth/refresh"] {
        let (status, body) =
            call_raw(&app, Method::POST, path, Some("application/json"), b"").await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}: {body}");
        assert_eq!(
            body["message"],
            "Body cannot be empty when content-type is set to 'application/json'"
        );
        assert!(body["message"].is_string(), "{path}: {body}");
        assert!(body["requestId"].as_str().is_some(), "{path}: {body}");

        let (status, body) = call_raw(
            &app,
            Method::POST,
            path,
            Some("application/json; charset=utf-8"),
            b"{",
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}: {body}");
        assert_eq!(
            body["message"],
            "Body is not valid JSON but content-type is set to 'application/json'"
        );
        assert!(body["message"].is_string(), "{path}: {body}");
    }
}

#[derive(Clone)]
struct BufferWriter(Arc<Mutex<Vec<u8>>>);

impl io::Write for BufferWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.lock().expect("log buffer").extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for BufferWriter {
    type Writer = BufferWriter;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// Process-global capture for the log-hygiene test.
///
/// Tracing callsite interest is process-global, so a scoped dispatcher races
/// with the other tests in this binary. Installing one subscriber for the
/// whole test process keeps the callsite cache consistent; other tests log
/// ordinary request lines into the same buffer, which is harmless because the
/// assertions only look for the unique secret values below.
static LOG_BUFFER: std::sync::OnceLock<Arc<Mutex<Vec<u8>>>> = std::sync::OnceLock::new();

fn global_log_buffer() -> Arc<Mutex<Vec<u8>>> {
    LOG_BUFFER
        .get_or_init(|| {
            let buffer = Arc::new(Mutex::new(Vec::new()));
            let subscriber = tracing_subscriber::fmt()
                .json()
                .with_writer(BufferWriter(Arc::clone(&buffer)))
                .with_ansi(false)
                .finish();
            let _ = tracing::subscriber::set_global_default(subscriber);
            buffer
        })
        .clone()
}

#[tokio::test(flavor = "current_thread")]
async fn logs_record_pathname_only_and_never_secrets() {
    let buffer = global_log_buffer();
    tracing::callsite::rebuild_interest_cache();
    buffer.lock().expect("log buffer").clear();

    let secret_token = "super-secret-jwt-value";
    let secret_password = "hunter2-secret-password";
    let app = app(MemoryStore::new());

    // The query string carries a token; the body and header carry secrets.
    let _ = call(
        &app,
        Method::POST,
        "/auth/local/login?token=super-secret-jwt-value",
        Some(json!({"email": "x@example.com", "password": secret_password})),
        Some(secret_token),
    )
    .await;
    let _ = call(
        &app,
        Method::GET,
        "/auth/me?token=super-secret-jwt-value",
        None,
        Some(secret_token),
    )
    .await;

    let logs = String::from_utf8(buffer.lock().expect("log buffer").clone()).expect("utf-8 logs");
    assert!(logs.contains("/auth/local/login"), "logs: {logs}");
    assert!(logs.contains("/auth/me"), "logs: {logs}");
    assert!(!logs.contains("token="), "query string leaked: {logs}");
    assert!(!logs.contains(secret_token), "JWT leaked: {logs}");
    assert!(!logs.contains(secret_password), "password leaked: {logs}");
}
