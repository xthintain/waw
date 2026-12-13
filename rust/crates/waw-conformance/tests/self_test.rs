//! End-to-end self-test: two in-process stubs, the committed suite, and the
//! JSON report. Also proves the comparator is sensitive to drift and that raw
//! tokens never reach the report.

use waw_conformance::json::JsonValue;
use waw_conformance::report::REPORT_SCHEMA_V1;
use waw_conformance::self_test;

#[test]
fn positive_self_test_passes_against_two_stubs() {
    let report = self_test::run_self_test().expect("self-test runs");
    let summary = report.summary();
    assert_eq!(summary.cases, 5, "suite has five cases");
    assert_eq!(
        summary.errors,
        0,
        "no transport errors:\n{}",
        report.to_pretty()
    );
    assert_eq!(
        summary.failed,
        0,
        "no failed cases:\n{}",
        report.to_pretty()
    );
    assert!(summary.ok());
}

#[test]
fn divergent_candidate_fails_and_report_redacts_tokens() {
    let report = self_test::run_divergent_self_test().expect("self-test runs");
    let summary = report.summary();
    assert_eq!(
        summary.errors, 0,
        "drift is a mismatch, not a transport error"
    );
    assert!(
        summary.failed >= 2,
        "both health cases must fail:\n{}",
        report.to_pretty()
    );
    let text = report.to_pretty();
    assert!(
        text.contains("/body/service"),
        "diff names the drifted field"
    );
    assert!(
        !text.contains("baseline-access-") && !text.contains("candidate-access-"),
        "generated tokens must not appear in the report"
    );
    assert!(
        !text.contains("baseline-refresh-") && !text.contains("candidate-refresh-"),
        "generated refresh tokens must not appear in the report"
    );
    assert!(!text.contains("Bearer baseline-"));
}

#[test]
fn report_carries_versions_urls_and_commands() {
    let report = self_test::run_self_test().expect("self-test runs");
    let document = report.document();
    assert_eq!(
        document.object_get("schema").and_then(JsonValue::as_str),
        Some(REPORT_SCHEMA_V1)
    );
    assert_eq!(
        document.object_get("mode").and_then(JsonValue::as_str),
        Some("self-test")
    );
    let schemas = document.object_get("schemas").expect("schemas");
    assert_eq!(
        schemas.object_get("suite").and_then(JsonValue::as_str),
        Some(waw_conformance::suite::SUITE_SCHEMA_V1)
    );
    assert_eq!(
        schemas
            .object_get("normalization")
            .and_then(JsonValue::as_str),
        Some(waw_conformance::normalize::NORMALIZATION_SCHEMA_V1)
    );
    let base_urls = document.object_get("baseUrls").expect("base urls");
    for side in ["baseline", "candidate"] {
        let url = base_urls
            .object_get(side)
            .and_then(JsonValue::as_str)
            .unwrap_or_default();
        assert!(url.starts_with("http://127.0.0.1:"), "{side} url: {url}");
    }
    let commands = document.object_get("commands").expect("commands");
    assert!(commands
        .object_get("harnessArgv")
        .and_then(JsonValue::as_array)
        .is_some_and(|items| !items.is_empty()));
    assert!(commands
        .object_get("cwd")
        .and_then(JsonValue::as_str)
        .is_some());
}

#[test]
fn committed_health_fixture_still_matches_the_self_test_contract() {
    // The self-test suite intentionally mirrors `docx/fixtures/contracts/health.json`
    // (T002 owns that file; this test only reads it). A change there should
    // force this harness's expectations to be revisited.
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../docx/fixtures/contracts/health.json");
    let source = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    let fixture = JsonValue::parse(&source).expect("health fixture is JSON");
    assert_eq!(
        fixture.object_get("schema").and_then(JsonValue::as_str),
        Some("waw-health-bodies/1")
    );
    let allow_list = fixture
        .object_get("normalization")
        .and_then(|normalization| normalization.object_get("allowList"))
        .and_then(JsonValue::as_array)
        .expect("normalization allow list");
    assert_eq!(
        allow_list,
        &[JsonValue::String("requestId".to_owned())],
        "health normalization stays exactly [requestId]"
    );
    let endpoints = fixture.object_get("endpoints").expect("endpoints");
    for (key, service) in [("authService", "auth-service"), ("gateway", "gateway")] {
        let endpoint = endpoints.object_get(key).expect(key);
        assert_eq!(
            endpoint.object_get("path").and_then(JsonValue::as_str),
            Some("/health")
        );
        assert_eq!(
            endpoint.object_get("status").and_then(JsonValue::as_u64),
            Some(200)
        );
        let body = endpoint.object_get("body").expect("body");
        assert_eq!(
            body.object_get("status").and_then(JsonValue::as_str),
            Some("ok")
        );
        assert_eq!(
            body.object_get("service").and_then(JsonValue::as_str),
            Some(service)
        );
    }
}
