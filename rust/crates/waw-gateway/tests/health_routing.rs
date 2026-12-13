//! Health body and routing/static-serving tests.

mod common;

use axum::http::{Method, StatusCode};
use serde_json::Value;

use common::{
    base_config, http_get, http_request, spawn_gateway_with_config, unused_addr, TestGateway,
};

async fn gateway_with_dist(dist: Option<std::path::PathBuf>) -> TestGateway {
    let agent = unused_addr().await;
    let auth = unused_addr().await;
    spawn_gateway_with_config(base_config(agent, auth, dist)).await
}

#[tokio::test]
async fn health_returns_exact_gateway_body() {
    let gateway = gateway_with_dist(None).await;

    let response = http_get(gateway.addr, "/health").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(
        response
            .headers
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/json; charset=utf-8")
    );

    let body: Value = response.json();
    let object = body.as_object().expect("health body is an object");
    let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["requestId", "service", "status"]);
    assert_eq!(body["status"], "ok");
    assert_eq!(body["service"], "gateway");
    let request_id = body["requestId"].as_str().expect("requestId string");
    assert!(uuid::Uuid::parse_str(request_id).is_ok());
}

#[tokio::test]
async fn health_echoes_request_id_headers() {
    let gateway = gateway_with_dist(None).await;

    let response = http_request(
        gateway.addr,
        Method::GET,
        "/health",
        &[("x-request-id", "client-request-1")],
        None,
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.json()["requestId"], "client-request-1");

    let response = http_request(
        gateway.addr,
        Method::GET,
        "/health",
        &[("request-id", "fastify-request-1")],
        None,
    )
    .await;
    assert_eq!(response.json()["requestId"], "fastify-request-1");
}

#[tokio::test]
async fn serves_static_files_and_spa_fallback() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").expect("index");
    std::fs::create_dir_all(dir.path().join("assets")).expect("assets dir");
    std::fs::write(dir.path().join("assets/app.js"), "console.log('app')").expect("asset");
    let gateway = gateway_with_dist(Some(dir.path().to_path_buf())).await;

    let response = http_get(gateway.addr, "/").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.text(), "<html>spa</html>");
    assert_eq!(
        response
            .headers
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("text/html; charset=utf-8")
    );

    let response = http_get(gateway.addr, "/sessions/abc-123").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.text(), "<html>spa</html>");

    let response = http_get(gateway.addr, "/assets/app.js").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.text(), "console.log('app')");
    assert_eq!(
        response
            .headers
            .get("content-type")
            .and_then(|value| value.to_str().ok()),
        Some("application/javascript; charset=utf-8")
    );

    let response = http_get(gateway.addr, "/missing-asset.js").await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);

    let response = http_get(gateway.addr, "/%2e%2e/%2e%2e/etc/passwd").await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);

    let response = http_get(gateway.addr, "/health/extra").await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);

    let response = http_get(gateway.addr, "/deeply/nested/route").await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.text(), "<html>spa</html>");
}

#[tokio::test]
async fn head_requests_have_no_body() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").expect("index");
    let gateway = gateway_with_dist(Some(dir.path().to_path_buf())).await;

    let response = http_request(gateway.addr, Method::HEAD, "/", &[], None).await;
    assert_eq!(response.status, StatusCode::OK);
    assert!(response.body.is_empty());
    assert_eq!(
        response
            .headers
            .get("content-length")
            .and_then(|value| value.to_str().ok()),
        Some("<html>spa</html>".len().to_string().as_str())
    );
}

#[tokio::test]
async fn no_web_dist_means_api_only() {
    let gateway = gateway_with_dist(None).await;
    let response = http_get(gateway.addr, "/").await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn non_get_static_paths_are_not_served() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("index.html"), "<html>spa</html>").expect("index");
    let gateway = gateway_with_dist(Some(dir.path().to_path_buf())).await;

    let response = http_request(gateway.addr, Method::POST, "/somewhere", &[], None).await;
    assert_eq!(response.status, StatusCode::NOT_FOUND);
}
