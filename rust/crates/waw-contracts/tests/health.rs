//! Freeze tests for `docx/fixtures/contracts/health.json`.
//!
//! The auth-service and gateway bodies are frozen separately. The only
//! normalized value is `requestId`; any drift in `status` or `service` must fail
//! even after normalization.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use serde_json::{json, Map, Value};
use waw_contracts::{
    HealthBody, HealthFixture, AUTH_SERVICE_HEALTH_SERVICE, GATEWAY_HEALTH_SERVICE,
    HEALTH_NORMALIZATION_ALLOW_LIST, HEALTH_PATH, HEALTH_STATUS_OK,
};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn fixture() -> HealthFixture {
    let path = repo_root().join("docx/fixtures/contracts/health.json");
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("cannot read {}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("health.json parse: {error}"))
}

fn body_object(body: &HealthBody) -> Map<String, Value> {
    serde_json::to_value(body)
        .unwrap()
        .as_object()
        .cloned()
        .unwrap()
}

#[test]
fn health_fixture_freezes_both_services_separately() {
    let fixture = fixture();
    assert_eq!(fixture.schema, "waw-health-bodies/1");
    assert_eq!(fixture.endpoints.auth_service.method, "GET");
    assert_eq!(fixture.endpoints.gateway.method, "GET");
    assert_eq!(fixture.endpoints.auth_service.path, HEALTH_PATH);
    assert_eq!(fixture.endpoints.gateway.path, HEALTH_PATH);
    assert_eq!(fixture.endpoints.auth_service.status, 200);
    assert_eq!(fixture.endpoints.gateway.status, 200);

    assert_eq!(fixture.endpoints.auth_service.body.status, HEALTH_STATUS_OK);
    assert_eq!(
        fixture.endpoints.auth_service.body.service,
        AUTH_SERVICE_HEALTH_SERVICE
    );
    assert_eq!(fixture.endpoints.gateway.body.status, HEALTH_STATUS_OK);
    assert_eq!(
        fixture.endpoints.gateway.body.service,
        GATEWAY_HEALTH_SERVICE
    );

    assert_eq!(
        fixture.sources.auth_service,
        "services/auth-service/src/api/health.controller.ts"
    );
    assert_eq!(
        fixture.sources.gateway,
        "services/gateway/src/api/health.controller.ts"
    );
}

#[test]
fn health_bodies_have_exactly_three_keys() {
    let fixture = fixture();
    for body in [
        &fixture.endpoints.auth_service.body,
        &fixture.endpoints.gateway.body,
    ] {
        let object = body_object(body);
        let keys: BTreeSet<&str> = object.keys().map(String::as_str).collect();
        assert_eq!(keys, BTreeSet::from(["requestId", "service", "status"]));
        assert!(object.get("requestId").unwrap().is_string());
    }
}

#[test]
fn normalization_allow_list_is_request_id_only() {
    let fixture = fixture();
    assert_eq!(
        fixture.normalization.allow_list,
        HEALTH_NORMALIZATION_ALLOW_LIST
    );
    assert_eq!(
        fixture.normalization.allow_list,
        vec!["requestId".to_owned()]
    );
}

#[test]
fn normalization_replaces_request_id_and_preserves_everything_else() {
    let fixture = fixture();
    let mut object = body_object(&fixture.endpoints.auth_service.body);
    fixture.normalization.apply_to(&mut object);

    assert_eq!(object.get("requestId"), Some(&json!("<per-request>")));
    assert_eq!(object.get("status"), Some(&json!("ok")));
    assert_eq!(object.get("service"), Some(&json!("auth-service")));

    // A real regression in a non-allow-listed field survives normalization.
    let mut regressed = body_object(&fixture.endpoints.gateway.body);
    regressed.insert("status".to_owned(), json!("degraded"));
    fixture.normalization.apply_to(&mut regressed);
    assert_eq!(regressed.get("status"), Some(&json!("degraded")));
    assert_eq!(regressed.get("service"), Some(&json!("gateway")));

    // The implementation is driven by the recorded list: adding a key would
    // widen normalization, which is exactly why the fixture pins the list to
    // one entry. This guards the mechanism, not a shipped rule.
    let mut widened = fixture.normalization.clone();
    widened.allow_list.push("service".to_owned());
    let mut object = body_object(&fixture.endpoints.auth_service.body);
    widened.apply_to(&mut object);
    assert_eq!(object.get("service"), Some(&json!("<per-request>")));
}

#[test]
fn constructors_match_the_frozen_bodies() {
    let fixture = fixture();
    let auth = HealthBody::auth_service(&fixture.endpoints.auth_service.body.request_id);
    let gateway = HealthBody::gateway(&fixture.endpoints.gateway.body.request_id);
    assert_eq!(auth, fixture.endpoints.auth_service.body);
    assert_eq!(gateway, fixture.endpoints.gateway.body);
    assert_ne!(auth.service, gateway.service);
}
