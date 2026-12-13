//! JWT guard behavior over `/api`.

mod common;

use axum::http::{Method, StatusCode};
use serde_json::json;

use common::{
    access_token, expired_access_token, header_value, http_get, http_request, refresh_token,
    spawn_gateway_for, spawn_upstream, TEST_SECRET,
};

#[tokio::test]
async fn rejects_missing_bearer_token() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let response = http_get(gateway.addr, "/api/sessions").await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    let body = response.json();
    assert_eq!(body["statusCode"], 401);
    assert_eq!(body["message"]["message"], "missing bearer token");
    assert!(body["requestId"].as_str().is_some());
    assert_eq!(agent.recorded.len(), 0, "guard must run before the proxy");
}

#[tokio::test]
async fn rejects_malformed_and_wrong_type_tokens() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions",
        &[("authorization", "Bearer not-a-jwt")],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        response.json()["message"]["message"],
        "invalid or expired token"
    );

    let refresh = refresh_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions",
        &[("authorization", &format!("Bearer {refresh}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        response.json()["message"]["message"],
        "not a valid access token"
    );

    let expired = expired_access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions",
        &[("authorization", &format!("Bearer {expired}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        response.json()["message"]["message"],
        "invalid or expired token"
    );

    assert_eq!(agent.recorded.len(), 0);
}

#[tokio::test]
async fn accepts_existing_node_style_access_token_and_forwards_headers() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let authorization = format!("Bearer {token}");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions?includeArchived=1",
        &[
            ("authorization", authorization.as_str()),
            ("x-request-id", "guard-request-1"),
        ],
        None,
    )
    .await;

    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.json(), json!({"ok": true}));

    let seen = agent.recorded.last().expect("agent was called");
    assert_eq!(seen.method, "GET");
    assert_eq!(seen.path, "/sessions");
    assert_eq!(seen.query.as_deref(), Some("includeArchived=1"));
    assert_eq!(
        header_value(&seen, "authorization"),
        Some(authorization.as_str())
    );
    assert_eq!(header_value(&seen, "x-request-id"), Some("guard-request-1"));
    assert_eq!(auth.recorded.len(), 0);
}

#[tokio::test]
async fn public_auth_bootstrap_routes_skip_the_guard() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let body = json!({"email": "user@example.com", "password": "pw"}).to_string();
    let response = http_request(
        gateway.addr,
        Method::POST,
        "/api/auth/local/login",
        &[("content-type", "application/json")],
        Some(body.into_bytes()),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);

    let seen = auth.recorded.last().expect("auth-service was called");
    assert_eq!(seen.method, "POST");
    assert_eq!(seen.path, "/auth/local/login");
    assert_eq!(header_value(&seen, "authorization"), None);
    assert_eq!(agent.recorded.len(), 0);
}

#[tokio::test]
async fn oauth_routes_are_public_for_all_methods() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let response = http_get(gateway.addr, "/api/auth/oauth/github").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(
        auth.recorded.last().expect("auth was called").path,
        "/auth/oauth/github"
    );
}

#[tokio::test]
async fn cors_preflight_is_answered_without_a_token() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let response = http_request(
        gateway.addr,
        Method::OPTIONS,
        "/api/sessions",
        &[
            ("origin", "http://127.0.0.1:5173"),
            ("access-control-request-method", "GET"),
            ("access-control-request-headers", "authorization"),
        ],
        None,
    )
    .await;

    assert!(
        response.status.is_success(),
        "preflight must not be rejected, got {}",
        response.status
    );
    assert_eq!(
        response
            .headers
            .get("access-control-allow-origin")
            .and_then(|value| value.to_str().ok()),
        Some("*")
    );
    assert_eq!(agent.recorded.len(), 0);
}
