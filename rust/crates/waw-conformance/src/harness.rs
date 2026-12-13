//! Suite execution and report assembly.
//!
//! Every case runs the baseline and the candidate independently, normalizes
//! generated values per side, checks each side against the fixture expectation,
//! then compares the two normalized observations. A transport/protocol failure
//! makes the case an **error**; a value mismatch makes it a **failed** case.
//! Both are reported, and neither aborts the remaining cases.
//!
//! HTTP / sequence execution lives in [`crate::http_case`]; SSE / WebSocket
//! sides live in [`crate::stream`]. This module owns the suite loop, the stream
//! comparison, and report metadata.

use std::time::{Duration, Instant};

use crate::case::{prefixed, CaseExecution};
use crate::compare::{check_event_expectation, diff_event_sequences, DiffCollector, Difference};
use crate::http::{BaseUrl, Headers};
use crate::json::JsonValue;
use crate::normalize::Normalization;
use crate::report::{build_report, now_unix_ms, redact_url, Report, RunMetadata, Summary};
use crate::stream::{self, StreamSide};
use crate::suite::{Case, SseCase, Suite, WsCase};

pub struct HarnessConfig {
    pub baseline: BaseUrl,
    pub candidate: BaseUrl,
    pub timeout: Duration,
    pub mode: String,
    pub argv: Vec<String>,
    pub cwd: String,
    pub gate_command: Option<String>,
}

pub fn run_suite(suite: &Suite, config: &HarnessConfig) -> Report {
    let started_at = now_unix_ms();
    let default_timeout_ms = config.timeout.as_millis() as u64;
    let mut summary = Summary::default();
    let mut cases = Vec::new();

    for case in &suite.cases {
        let timeout_ms = case.timeout_ms(default_timeout_ms);
        let timeout = Duration::from_millis(timeout_ms);
        let case_started = Instant::now();
        let mut execution = match case {
            Case::Http(http) => {
                crate::http_case::run_http_case(http, &suite.normalization, config, timeout)
            }
            Case::Sequence(sequence) => {
                crate::http_case::run_sequence_case(sequence, &suite.normalization, config, timeout)
            }
            Case::Sse(sse) => run_stream_case(
                "sse",
                &sse.path,
                &sse.headers,
                None,
                &suite.normalization,
                config,
                timeout,
                StreamFlavor::Sse(sse),
            ),
            Case::Ws(ws) => run_stream_case(
                "ws",
                &ws.path,
                &ws.headers,
                Some(ws.send.clone()),
                &suite.normalization,
                config,
                timeout,
                StreamFlavor::Ws(ws),
            ),
        };
        execution.timeout_ms = timeout_ms;
        let status = if !execution.errors.is_empty() {
            "error"
        } else if !execution.differences.is_empty() {
            "fail"
        } else {
            "pass"
        };
        summary.record(status);

        let differences = execution
            .differences
            .iter()
            .map(Difference::to_json)
            .collect::<Vec<_>>();
        let case_json = crate::json_obj! {
            "name" => case.name(),
            "kind" => case.kind(),
            "status" => status,
            "timeoutMs" => execution.timeout_ms,
            "durationMs" => case_started.elapsed().as_millis() as u64,
            "errors" => execution.errors,
            "differences" => differences,
            "observed" => execution.detail,
        };
        cases.push(case_json);
    }

    let finished_at = now_unix_ms();
    let metadata = RunMetadata {
        mode: config.mode.clone(),
        suite_name: suite.name.clone(),
        suite_schema: crate::suite::SUITE_SCHEMA_V1.to_owned(),
        normalization_schema: crate::normalize::NORMALIZATION_SCHEMA_V1.to_owned(),
        baseline_base_url: config.baseline.raw().to_owned(),
        candidate_base_url: config.candidate.raw().to_owned(),
        started_unix_ms: started_at,
        finished_unix_ms: finished_at,
        argv: config.argv.clone(),
        cwd: config.cwd.clone(),
        gate_command: config.gate_command.clone(),
    };
    let notes = vec![
        "Normalization is limited to the finite, versioned allow-list printed under `normalization`; every other value is compared literally.".to_owned(),
        "Objects compare structurally (key order ignored); arrays compare in order (PLAN.md §2.2 rule 4).".to_owned(),
        "Fixture expectations are checked on each side before the baseline/candidate comparison, so identical drift on both sides still fails.".to_owned(),
        "Batch 1 runs this harness against in-process stubs; live Node/Rust parity is wired in Phase 1.".to_owned(),
        "The dependency-free build speaks http:// only; https:// origins are rejected explicitly.".to_owned(),
    ];
    build_report(&metadata, &suite.normalization, summary, cases, notes)
}

enum StreamFlavor<'a> {
    Sse(&'a SseCase),
    Ws(&'a WsCase),
}

#[allow(clippy::too_many_arguments)]
fn run_stream_case(
    kind: &str,
    path: &str,
    headers: &Headers,
    send: Option<Vec<JsonValue>>,
    normalization: &Normalization,
    config: &HarnessConfig,
    timeout: Duration,
    flavor: StreamFlavor<'_>,
) -> CaseExecution {
    let mut execution = CaseExecution::new(timeout.as_millis() as u64);
    let (baseline, candidate) = match &flavor {
        StreamFlavor::Sse(case) => (
            stream::run_sse_side(&config.baseline, case, normalization, timeout),
            stream::run_sse_side(&config.candidate, case, normalization, timeout),
        ),
        StreamFlavor::Ws(case) => (
            stream::run_ws_side(&config.baseline, case, normalization, timeout),
            stream::run_ws_side(&config.candidate, case, normalization, timeout),
        ),
    };
    if let Some(error) = &baseline.error {
        execution.record_error("baseline", None, error);
    }
    if let Some(error) = &candidate.error {
        execution.record_error("candidate", None, error);
    }

    let expected = match &flavor {
        StreamFlavor::Sse(case) => &case.expected,
        StreamFlavor::Ws(case) => &case.expected,
    };
    if !baseline.failed() && !candidate.failed() {
        check_stream_expectation(expected, &baseline, "/baseline", &mut execution);
        check_stream_expectation(expected, &candidate, "/candidate", &mut execution);
        let mut collector = DiffCollector::default();
        if let (Some(left), Some(right)) = (baseline.status, candidate.status) {
            if left != right {
                collector.push(
                    "/status",
                    "status",
                    left.to_string(),
                    right.to_string(),
                    "stream HTTP status differs",
                );
            }
        }
        diff_event_sequences(&baseline.events, &candidate.events, &mut collector);
        execution.differences.extend(collector.into_vec());
    }

    let mut send_registry = crate::normalize::PlaceholderRegistry::new();
    let send_record = send.map(|messages| {
        messages
            .into_iter()
            .map(|mut message| {
                normalization.apply_json(&mut message, &mut send_registry);
                message
            })
            .collect::<Vec<_>>()
    });
    let request = crate::json_obj! {
        "kind" => kind,
        "method" => "GET",
        "path" => redact_url(path),
        "headers" => stream::recorded_headers(headers),
        "send" => send_record,
    };
    execution.detail = crate::json_obj! {
        "request" => request,
        "baseline" => baseline.to_json(),
        "candidate" => candidate.to_json(),
    };
    execution
}

fn check_stream_expectation(
    expected: &crate::suite::StreamExpectation,
    side: &StreamSide,
    prefix: &str,
    execution: &mut CaseExecution,
) {
    let mut collector = DiffCollector::default();
    if expected.events.len() != side.events.len() {
        collector.push(
            "/events",
            "length",
            expected.events.len().to_string(),
            side.events.len().to_string(),
            "event count differs from the fixture",
        );
    }
    check_event_expectation(&expected.events, &side.events, &mut collector);
    execution
        .differences
        .extend(prefixed(prefix, collector.into_vec()));
}
