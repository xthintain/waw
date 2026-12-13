//! HTTP and multi-step HTTP sequence case execution.
//!
//! A single request and each sequence step run the same pipeline: send the
//! fixture request, parse the JSON body, normalize generated values with the
//! side-local registry, check the fixture expectation, then diff baseline
//! against candidate. A sequence shares one registry and one variable set per
//! side so `{{capturedToken}}` placeholders stay consistent across steps.

use std::collections::HashMap;
use std::time::Duration;

use crate::case::{prefixed, CaseExecution};
use crate::compare::{
    check_http_expectation, diff_exact, diff_header_sets, diff_status, DiffCollector, Difference,
};
use crate::error::Error;
use crate::harness::HarnessConfig;
use crate::http::{BaseUrl, Headers, HttpClient, HttpRequest};
use crate::json::JsonValue;
use crate::normalize::{AppliedStats, Normalization, PlaceholderRegistry};
use crate::report::redact_url;
use crate::suite::{substitute_json, substitute_text, ExpectedHttp, HttpCase, SequenceCase};

#[derive(Debug)]
pub(crate) struct SideHttp {
    pub(crate) status: u16,
    /// All response headers after normalization (values for generated headers
    /// are placeholders).
    pub(crate) headers: Headers,
    /// Parsed body before normalization, kept only for capture.
    pub(crate) raw_body: JsonValue,
    /// Wire length of the response body, before parsing/normalization.
    pub(crate) raw_body_bytes: usize,
    /// Body after normalization.
    pub(crate) body: JsonValue,
    pub(crate) applied: AppliedStats,
}

pub(crate) fn run_http_case(
    case: &HttpCase,
    normalization: &Normalization,
    config: &HarnessConfig,
    timeout: Duration,
) -> CaseExecution {
    let mut execution = CaseExecution::new(timeout.as_millis() as u64);
    let selected = selected_headers(case.expected.as_ref());
    let mut record_registry = PlaceholderRegistry::new();
    let request_record = record_request(
        &case.method,
        &case.path,
        &case.headers,
        case.body.as_ref(),
        normalization,
        &mut record_registry,
    );

    let mut baseline_registry = PlaceholderRegistry::new();
    let mut candidate_registry = PlaceholderRegistry::new();
    let baseline = execute_http_side(
        &config.baseline,
        &case.method,
        &case.path,
        &case.headers,
        case.body.as_ref(),
        normalization,
        &mut baseline_registry,
        timeout,
    );
    let candidate = execute_http_side(
        &config.candidate,
        &case.method,
        &case.path,
        &case.headers,
        case.body.as_ref(),
        normalization,
        &mut candidate_registry,
        timeout,
    );

    let baseline_json = baseline
        .as_ref()
        .ok()
        .map(|side| side_json_with_selected(side, &selected));
    let candidate_json = candidate
        .as_ref()
        .ok()
        .map(|side| side_json_with_selected(side, &selected));

    match (baseline, candidate) {
        (Ok(left), Ok(right)) => {
            if let Some(expected) = &case.expected {
                let mut collector = DiffCollector::default();
                check_http_expectation(
                    &effective_expectation(expected, normalization),
                    left.status,
                    &left.headers,
                    &stripped_body(&left.body, normalization),
                    &mut collector,
                );
                execution
                    .differences
                    .extend(prefixed("/baseline", collector.into_vec()));

                let mut collector = DiffCollector::default();
                check_http_expectation(
                    &effective_expectation(expected, normalization),
                    right.status,
                    &right.headers,
                    &stripped_body(&right.body, normalization),
                    &mut collector,
                );
                execution
                    .differences
                    .extend(prefixed("/candidate", collector.into_vec()));
            }

            let mut collector = DiffCollector::default();
            diff_status(left.status, right.status, &mut collector);
            diff_header_sets(&left.headers, &right.headers, &selected, &mut collector);
            diff_exact(&left.body, &right.body, "/body", &mut collector);
            execution.differences.extend(collector.into_vec());

            execution.detail = crate::json_obj! {
                "request" => request_record,
                "baseline" => baseline_json.unwrap_or(JsonValue::Null),
                "candidate" => candidate_json.unwrap_or(JsonValue::Null),
            };
        }
        (left, right) => {
            if let Err(error) = left {
                execution.record_error("baseline", None, &error);
            }
            if let Err(error) = right {
                execution.record_error("candidate", None, &error);
            }
            execution.detail = crate::json_obj! {
                "request" => request_record,
                "baselineObserved" => baseline_json.unwrap_or(JsonValue::Null),
                "candidateObserved" => candidate_json.unwrap_or(JsonValue::Null),
            };
        }
    }
    execution
}

pub(crate) fn run_sequence_case(
    case: &SequenceCase,
    normalization: &Normalization,
    config: &HarnessConfig,
    timeout: Duration,
) -> CaseExecution {
    let mut execution = CaseExecution::new(timeout.as_millis() as u64);
    let baseline = run_sequence_side(&config.baseline, case, normalization, timeout);
    let candidate = run_sequence_side(&config.candidate, case, normalization, timeout);
    for (side_name, side) in [("baseline", &baseline), ("candidate", &candidate)] {
        if let Some(error) = &side.error {
            execution.record_error(side_name, side.error_step.as_deref(), error);
        }
    }

    let step_count = baseline.steps.len().max(candidate.steps.len());
    let mut steps_json = Vec::new();
    for index in 0..step_count {
        let left = baseline.steps.get(index);
        let right = candidate.steps.get(index);
        let name = left
            .map(|step| step.name.clone())
            .or_else(|| right.map(|step| step.name.clone()))
            .unwrap_or_else(|| format!("step-{}", index + 1));
        let step_prefix = format!("/steps/{}", escape_pointer(&name));
        let mut step_json = crate::json_obj! {
            "name" => name.clone(),
        };

        match (left, right) {
            (Some(left), Some(right)) => {
                if let Some(expected) = left.expected.as_ref() {
                    let mut collector = DiffCollector::default();
                    check_http_expectation(
                        &effective_expectation(expected, normalization),
                        left.side.status,
                        &left.side.headers,
                        &stripped_body(&left.side.body, normalization),
                        &mut collector,
                    );
                    execution.differences.extend(prefixed(
                        &format!("{step_prefix}/baseline"),
                        collector.into_vec(),
                    ));
                }
                if let Some(expected) = right.expected.as_ref() {
                    let mut collector = DiffCollector::default();
                    check_http_expectation(
                        &effective_expectation(expected, normalization),
                        right.side.status,
                        &right.side.headers,
                        &stripped_body(&right.side.body, normalization),
                        &mut collector,
                    );
                    execution.differences.extend(prefixed(
                        &format!("{step_prefix}/candidate"),
                        collector.into_vec(),
                    ));
                }

                let selected = selected_headers(left.expected.as_ref());
                let mut collector = DiffCollector::default();
                diff_status(left.side.status, right.side.status, &mut collector);
                diff_header_sets(
                    &left.side.headers,
                    &right.side.headers,
                    &selected,
                    &mut collector,
                );
                diff_exact(&left.side.body, &right.side.body, "/body", &mut collector);
                execution
                    .differences
                    .extend(prefixed(&step_prefix, collector.into_vec()));

                step_json.object_insert(
                    "baseline",
                    crate::json_obj! {
                        "request" => left.request.clone(),
                        "response" => side_json_with_selected(&left.side, &selected),
                    },
                );
                step_json.object_insert(
                    "candidate",
                    crate::json_obj! {
                        "request" => right.request.clone(),
                        "response" => side_json_with_selected(&right.side, &selected),
                    },
                );
            }
            (Some(left), None) => {
                step_json.object_insert("baseline", side_json_with_selected(&left.side, &[]));
                execution.differences.push(Difference {
                    path: format!("{step_prefix}/candidate"),
                    kind: "missing",
                    expected: "step".to_owned(),
                    actual: "<missing>".to_owned(),
                    message: "candidate did not reach this step".to_owned(),
                });
            }
            (None, Some(right)) => {
                step_json.object_insert("candidate", side_json_with_selected(&right.side, &[]));
                execution.differences.push(Difference {
                    path: format!("{step_prefix}/baseline"),
                    kind: "missing",
                    expected: "step".to_owned(),
                    actual: "<missing>".to_owned(),
                    message: "baseline did not reach this step".to_owned(),
                });
            }
            (None, None) => {}
        }
        steps_json.push(step_json);
    }

    execution.detail = crate::json_obj! {
        "steps" => steps_json,
    };
    execution
}

#[derive(Debug)]
struct StepSide {
    name: String,
    request: JsonValue,
    side: SideHttp,
    expected: Option<ExpectedHttp>,
}

#[derive(Debug)]
struct SequenceSide {
    steps: Vec<StepSide>,
    error: Option<Error>,
    error_step: Option<String>,
}

fn run_sequence_side(
    base: &BaseUrl,
    case: &SequenceCase,
    normalization: &Normalization,
    timeout: Duration,
) -> SequenceSide {
    let mut variables: HashMap<String, String> = HashMap::new();
    let mut registry = PlaceholderRegistry::new();
    let mut steps = Vec::new();

    for step in &case.steps {
        let path = match substitute_text(&step.path, &variables) {
            Ok(path) => path,
            Err(error) => {
                return SequenceSide {
                    steps,
                    error: Some(error),
                    error_step: Some(step.name.clone()),
                };
            }
        };
        let headers = match substitute_headers(&step.headers, &variables) {
            Ok(headers) => headers,
            Err(error) => {
                return SequenceSide {
                    steps,
                    error: Some(error),
                    error_step: Some(step.name.clone()),
                };
            }
        };
        let body = match step
            .body
            .as_ref()
            .map(|body| substitute_json(body, &variables))
        {
            Some(Ok(body)) => Some(body),
            Some(Err(error)) => {
                return SequenceSide {
                    steps,
                    error: Some(error),
                    error_step: Some(step.name.clone()),
                };
            }
            None => None,
        };
        let request_record = record_request(
            &step.method,
            &path,
            &headers,
            body.as_ref(),
            normalization,
            &mut registry,
        );
        let side = match execute_http_side(
            base,
            &step.method,
            &path,
            &headers,
            body.as_ref(),
            normalization,
            &mut registry,
            timeout,
        ) {
            Ok(side) => side,
            Err(error) => {
                return SequenceSide {
                    steps,
                    error: Some(error),
                    error_step: Some(step.name.clone()),
                };
            }
        };

        for capture in &step.capture {
            let value = side.raw_body.pointer(&capture.pointer).cloned();
            match value {
                Some(JsonValue::String(text)) => {
                    variables.insert(capture.variable.clone(), text);
                }
                Some(other) => {
                    return SequenceSide {
                        steps,
                        error: Some(Error::protocol(format!(
                            "capture {} points at a non-string value: {}",
                            capture.variable,
                            other.to_compact()
                        ))),
                        error_step: Some(step.name.clone()),
                    };
                }
                None => {
                    return SequenceSide {
                        steps,
                        error: Some(Error::protocol(format!(
                            "capture {} pointer {} was not present",
                            capture.variable, capture.pointer
                        ))),
                        error_step: Some(step.name.clone()),
                    };
                }
            }
        }

        steps.push(StepSide {
            name: step.name.clone(),
            request: request_record,
            side,
            expected: step.expected.clone(),
        });
    }

    SequenceSide {
        steps,
        error: None,
        error_step: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn execute_http_side(
    base: &BaseUrl,
    method: &str,
    path: &str,
    headers: &Headers,
    body: Option<&JsonValue>,
    normalization: &Normalization,
    registry: &mut PlaceholderRegistry,
    timeout: Duration,
) -> Result<SideHttp, Error> {
    let client = HttpClient::new(base.clone(), timeout);
    let mut request = HttpRequest::new(method, path);
    request.headers = headers.clone();
    if let Some(body) = body {
        request.body = Some(body.to_compact().into_bytes());
    }
    let response = client.execute(&request)?;
    if response.status == 0 {
        return Err(Error::protocol("response has no status"));
    }
    let text = response.text()?;
    let raw_body = if text.trim().is_empty() {
        JsonValue::Null
    } else {
        JsonValue::parse(text).map_err(|error| {
            Error::protocol(format!(
                "response body ({} bytes) is not JSON: {error}",
                response.body.len()
            ))
        })?
    };
    let mut headers = response.headers.clone();
    let mut applied = normalization.apply_headers(&mut headers, registry);
    let mut body = raw_body.clone();
    applied.merge(normalization.apply_json(&mut body, registry));
    Ok(SideHttp {
        status: response.status,
        headers,
        raw_body,
        raw_body_bytes: response.body.len(),
        body,
        applied,
    })
}

fn effective_expectation(expected: &ExpectedHttp, normalization: &Normalization) -> ExpectedHttp {
    let headers = expected
        .headers
        .iter()
        .map(|(name, value)| {
            if normalization.header_is_normalized(name) {
                (name.clone(), None)
            } else {
                (name.clone(), value.clone())
            }
        })
        .collect();
    let mut body = expected.body.clone();
    if let Some(body) = &mut body {
        normalization.strip_ignored(body);
    }
    ExpectedHttp {
        status: expected.status,
        headers,
        body,
        body_mode: expected.body_mode,
    }
}

fn stripped_body(body: &JsonValue, normalization: &Normalization) -> JsonValue {
    let mut stripped = body.clone();
    normalization.strip_ignored(&mut stripped);
    stripped
}

fn selected_headers(expected: Option<&ExpectedHttp>) -> Vec<String> {
    expected
        .map(|expected| {
            expected
                .headers
                .iter()
                .map(|(name, _)| name.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn side_json_with_selected(side: &SideHttp, selected: &[String]) -> JsonValue {
    let headers = selected_headers_object(&side.headers, selected);
    crate::json_obj! {
        "status" => side.status,
        "headers" => headers,
        "body" => side.body.clone(),
        "rawBodyBytes" => side.raw_body_bytes,
        "normalizationApplied" => side.applied.describe(),
    }
}

fn selected_headers_object(headers: &Headers, selected: &[String]) -> JsonValue {
    let mut object = Vec::new();
    for name in selected {
        if let Some(value) = crate::http::header_lookup(headers, name) {
            object.push((name.clone(), JsonValue::String(value.to_owned())));
        }
    }
    JsonValue::Object(object)
}

fn record_request(
    method: &str,
    path: &str,
    headers: &Headers,
    body: Option<&JsonValue>,
    normalization: &Normalization,
    registry: &mut PlaceholderRegistry,
) -> JsonValue {
    let mut normalized_headers = headers.clone();
    normalization.apply_headers(&mut normalized_headers, registry);
    let header_pairs = normalized_headers
        .iter()
        .map(|(name, value)| {
            let lower = name.to_ascii_lowercase();
            let value = if matches!(
                lower.as_str(),
                "authorization" | "cookie" | "proxy-authorization" | "x-api-key"
            ) {
                "<redacted>".to_owned()
            } else {
                value.clone()
            };
            (name.clone(), JsonValue::String(value))
        })
        .collect::<Vec<_>>();
    let body = body.map(|body| {
        let mut normalized = body.clone();
        normalization.apply_json(&mut normalized, registry);
        normalized
    });
    crate::json_obj! {
        "method" => method.to_owned(),
        "path" => redact_url(path),
        "headers" => JsonValue::Object(header_pairs),
        "body" => body,
    }
}

fn substitute_headers(
    headers: &Headers,
    variables: &HashMap<String, String>,
) -> Result<Headers, Error> {
    headers
        .iter()
        .map(|(name, value)| {
            Ok((
                substitute_text(name, variables)?,
                substitute_text(value, variables)?,
            ))
        })
        .collect()
}

fn escape_pointer(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalized_headers_are_not_pinned_by_expectations() {
        let normalization = Normalization::parse(
            &JsonValue::parse(
                r#"{"schema":"waw-conformance-normalization/1",
                    "headerRules":[{"name":"x-request-id","kind":"request-id"}]}"#,
            )
            .unwrap(),
        )
        .unwrap();
        let expected = ExpectedHttp {
            status: 200,
            headers: vec![
                (
                    "content-type".to_owned(),
                    Some("application/json".to_owned()),
                ),
                ("x-request-id".to_owned(), Some("literal".to_owned())),
            ],
            body: None,
            body_mode: crate::suite::MatchMode::Exact,
        };
        let effective = effective_expectation(&expected, &normalization);
        assert_eq!(effective.headers[0].1.as_deref(), Some("application/json"));
        assert_eq!(effective.headers[1].1, None);
    }

    #[test]
    fn request_records_redact_authorization_and_tokens() {
        let normalization = Normalization::parse(
            &JsonValue::parse(
                r#"{"schema":"waw-conformance-normalization/1",
                    "jsonRules":[{"pointer":"/refreshToken","kind":"token"}]}"#,
            )
            .unwrap(),
        )
        .unwrap();
        let headers = vec![("Authorization".to_owned(), "Bearer secret".to_owned())];
        let body = JsonValue::parse(r#"{"refreshToken":"raw-token"}"#).unwrap();
        let record = record_request(
            "POST",
            "/auth/refresh?token=abc",
            &headers,
            Some(&body),
            &normalization,
            &mut PlaceholderRegistry::new(),
        );
        let text = record.to_compact();
        assert!(!text.contains("secret"));
        assert!(!text.contains("raw-token"));
        assert!(text.contains("<token:1>"));
        assert!(text.contains("token=<redacted>"));
    }
}
