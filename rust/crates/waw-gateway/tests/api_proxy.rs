//! `/api` reverse-proxy tests.

mod common;

use axum::http::{Method, StatusCode};
use serde_json::json;

use common::{
    access_token, base_config, header_value, http_request, spawn_gateway_for,
    spawn_gateway_with_config, spawn_upstream, spawn_upstream_with_response, TEST_SECRET,
};

#[tokio::test]
async fn proxies_method_path_query_body_and_status() {
    let agent = spawn_upstream_with_response(
        StatusCode::CREATED,
        json!({"created": true, "source": "agent"}),
    )
    .await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let payload = json!({"name": "session", "nested": {"n": 1}}).to_string();
    let response = http_request(
        gateway.addr,
        Method::POST,
        "/api/sessions?includeArchived=0&x=%2F",
        &[
            ("authorization", &format!("Bearer {token}")),
            ("content-type", "application/json"),
            ("x-request-id", "proxy-request-1"),
        ],
        Some(payload.clone().into_bytes()),
    )
    .await;

    assert_eq!(response.status, StatusCode::CREATED);
    assert_eq!(response.json(), json!({"created": true, "source": "agent"}));
    assert_eq!(
        response
            .headers
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/json")
    );

    let seen = agent.recorded.last().expect("agent was called");
    assert_eq!(seen.method, "POST");
    assert_eq!(seen.path, "/sessions");
    assert_eq!(seen.query.as_deref(), Some("includeArchived=0&x=%2F"));
    assert_eq!(seen.body, payload.into_bytes());
    assert_eq!(
        header_value(&seen, "content-type"),
        Some("application/json")
    );
    assert_eq!(header_value(&seen, "x-request-id"), Some("proxy-request-1"));
    assert_eq!(auth.recorded.len(), 0);
}

#[tokio::test]
async fn routes_auth_paths_to_auth_service() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/auth/me",
        &[("authorization", &format!("Bearer {token}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);

    let seen = auth.recorded.last().expect("auth-service was called");
    assert_eq!(seen.method, "GET");
    assert_eq!(seen.path, "/auth/me");
    assert!(header_value(&seen, "authorization").is_some());
    assert_eq!(agent.recorded.len(), 0);
}

#[tokio::test]
async fn generates_request_id_when_client_sends_none() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions",
        &[("authorization", &format!("Bearer {token}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);

    let seen = agent.recorded.last().expect("agent was called");
    let request_id = header_value(&seen, "x-request-id").expect("request id header");
    assert!(uuid::Uuid::parse_str(request_id).is_ok());
}

#[tokio::test]
async fn agent_root_forwards_to_upstream_root() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(agent.addr, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api",
        &[("authorization", &format!("Bearer {token}"))],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(agent.recorded.last().expect("agent was called").path, "/");
}

#[tokio::test]
async fn body_limit_is_configurable_and_defaults_to_fastify_limit() {
    let agent = spawn_upstream(StatusCode::OK).await;
    let auth = spawn_upstream(StatusCode::OK).await;

    let mut config = base_config(agent.addr, auth.addr, None);
    assert_eq!(config.body_limit_bytes, 55 * 1024 * 1024);
    config.body_limit_bytes = 16;
    let gateway = spawn_gateway_with_config(config).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::POST,
        "/api/sessions",
        &[("authorization", &format!("Bearer {token}"))],
        Some(vec![b'x'; 128]),
    )
    .await;

    assert_eq!(response.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(agent.recorded.len(), 0);
}

#[tokio::test]
async fn upstream_failure_is_reported_as_bad_gateway_without_leaking_query() {
    let dead = common::unused_addr().await;
    let auth = spawn_upstream(StatusCode::OK).await;
    let gateway = spawn_gateway_for(dead, auth.addr).await;

    let token = access_token(TEST_SECRET, "user-1", "user@example.com");
    let response = http_request(
        gateway.addr,
        Method::GET,
        "/api/sessions?token=SECRET-VALUE",
        &[("authorization", &format!("Bearer {token}"))],
        None,
    )
    .await;

    assert_eq!(response.status, StatusCode::BAD_GATEWAY);
    assert_eq!(response.json()["statusCode"], 502);
    for line in gateway.logs.json_lines() {
        assert!(!line.contains("token="), "{line}");
        assert!(!line.contains("SECRET-VALUE"), "{line}");
    }
}
