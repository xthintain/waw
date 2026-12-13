//! Structural diffing for normalized HTTP bodies and event sequences.
//!
//! Every difference carries a JSON-pointer-ish path (with array indices), a
//! stable kind slug, and compact JSON renderings of both values. Values are
//! already normalized by the caller, so a diff never leaks a raw token.

use crate::json::JsonValue;
use crate::suite::{ExpectedEvent, ExpectedHttp, MatchMode};

/// One observed stream event after JSON parsing and normalization.
#[derive(Debug, Clone, PartialEq)]
pub struct ObservedEvent {
    /// SSE `event:` name or WS JSON `type`.
    pub event: String,
    /// SSE `id:` or the configured WS `idField` value.
    pub id: Option<String>,
    /// Parsed `data` payload (or the whole WS message).
    pub data: JsonValue,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Difference {
    pub path: String,
    /// Stable machine-readable slug: status, header, body, missing, extra,
    /// length, event, id, data, request.
    pub kind: &'static str,
    pub expected: String,
    pub actual: String,
    pub message: String,
}

impl Difference {
    pub fn to_json(&self) -> JsonValue {
        crate::json_obj! {
            "path" => self.path.clone(),
            "kind" => self.kind,
            "expected" => self.expected.clone(),
            "actual" => self.actual.clone(),
            "message" => self.message.clone(),
        }
    }
}

pub const MAX_DIFFERENCES: usize = 64;
const MAX_RENDERED_CHARS: usize = 400;

#[derive(Debug)]
pub struct DiffCollector {
    differences: Vec<Difference>,
    limit: usize,
    truncated: bool,
}

impl Default for DiffCollector {
    fn default() -> Self {
        Self::new(MAX_DIFFERENCES)
    }
}

impl DiffCollector {
    pub fn new(limit: usize) -> Self {
        Self {
            differences: Vec::new(),
            limit,
            truncated: false,
        }
    }

    pub fn push(
        &mut self,
        path: impl Into<String>,
        kind: &'static str,
        expected: impl Into<String>,
        actual: impl Into<String>,
        message: impl Into<String>,
    ) {
        if self.differences.len() >= self.limit {
            self.truncated = true;
            return;
        }
        self.differences.push(Difference {
            path: path.into(),
            kind,
            expected: truncate(expected.into()),
            actual: truncate(actual.into()),
            message: message.into(),
        });
    }

    pub fn is_empty(&self) -> bool {
        self.differences.is_empty()
    }

    pub fn len(&self) -> usize {
        self.differences.len()
    }

    pub fn truncated(&self) -> bool {
        self.truncated
    }

    pub fn into_vec(self) -> Vec<Difference> {
        self.differences
    }

    pub fn drain_into(&mut self, other: &mut DiffCollector) {
        for difference in self.differences.drain(..) {
            if other.differences.len() >= other.limit {
                other.truncated = true;
                continue;
            }
            other.differences.push(difference);
        }
        other.truncated |= self.truncated;
    }
}

fn truncate(text: String) -> String {
    if text.chars().count() <= MAX_RENDERED_CHARS {
        return text;
    }
    let mut clipped: String = text.chars().take(MAX_RENDERED_CHARS).collect();
    clipped.push('…');
    clipped
}

fn render(value: &JsonValue) -> String {
    value.to_compact()
}

fn child(path: &str, token: &str) -> String {
    let escaped = token.replace('~', "~0").replace('/', "~1");
    format!("{path}/{escaped}")
}

/// Exact comparison: same object key set, same array order.
pub fn diff_exact(
    expected: &JsonValue,
    actual: &JsonValue,
    path: &str,
    collector: &mut DiffCollector,
) {
    diff_inner(expected, actual, path, collector, MatchMode::Exact);
}

/// Subset comparison: expected object keys must exist and match; extra actual
/// keys are allowed. Arrays still compare element by element and by length.
pub fn diff_subset(
    expected: &JsonValue,
    actual: &JsonValue,
    path: &str,
    collector: &mut DiffCollector,
) {
    diff_inner(expected, actual, path, collector, MatchMode::Subset);
}

fn diff_inner(
    expected: &JsonValue,
    actual: &JsonValue,
    path: &str,
    collector: &mut DiffCollector,
    mode: MatchMode,
) {
    match (expected, actual) {
        (JsonValue::Object(expected_entries), JsonValue::Object(actual_entries)) => {
            for (key, expected_value) in expected_entries {
                match actual_entries.iter().find(|(name, _)| name == key) {
                    Some((_, actual_value)) => diff_inner(
                        expected_value,
                        actual_value,
                        &child(path, key),
                        collector,
                        mode,
                    ),
                    None => collector.push(
                        child(path, key),
                        "missing",
                        render(expected_value),
                        "<missing>",
                        format!("candidate is missing object key {key:?}"),
                    ),
                }
            }
            if mode == MatchMode::Exact {
                for (key, actual_value) in actual_entries {
                    if !expected_entries.iter().any(|(name, _)| name == key) {
                        collector.push(
                            child(path, key),
                            "extra",
                            "<missing>",
                            render(actual_value),
                            format!("candidate has an unexpected object key {key:?}"),
                        );
                    }
                }
            }
        }
        (JsonValue::Array(expected_items), JsonValue::Array(actual_items)) => {
            if expected_items.len() != actual_items.len() {
                collector.push(
                    path,
                    "length",
                    expected_items.len().to_string(),
                    actual_items.len().to_string(),
                    "array lengths differ",
                );
            }
            for (index, (expected_item, actual_item)) in
                expected_items.iter().zip(actual_items.iter()).enumerate()
            {
                diff_inner(
                    expected_item,
                    actual_item,
                    &child(path, &index.to_string()),
                    collector,
                    mode,
                );
            }
        }
        _ => {
            if expected != actual {
                collector.push(
                    path,
                    "body",
                    render(expected),
                    render(actual),
                    "values differ",
                );
            }
        }
    }
}

pub fn diff_status(expected: u16, actual: u16, collector: &mut DiffCollector) {
    if expected != actual {
        collector.push(
            "/status",
            "status",
            expected.to_string(),
            actual.to_string(),
            "HTTP status differs",
        );
    }
}

/// Compare selected response headers (case-insensitive names).
pub fn diff_headers(
    expected: &[(String, String)],
    actual: &[(String, String)],
    collector: &mut DiffCollector,
) {
    for (name, expected_value) in expected {
        let path = child("/headers", &name.to_ascii_lowercase());
        match crate::http::header_lookup(actual, name) {
            Some(actual_value) => {
                if actual_value.trim() != expected_value.trim() {
                    collector.push(
                        path,
                        "header",
                        expected_value.clone(),
                        actual_value.to_owned(),
                        format!("header {name} differs"),
                    );
                }
            }
            None => collector.push(
                path,
                "missing",
                expected_value.clone(),
                "<missing>",
                format!("candidate is missing header {name}"),
            ),
        }
    }
}

/// Compare a baseline's and a candidate's selected headers against each other.
pub fn diff_header_sets(
    baseline: &[(String, String)],
    candidate: &[(String, String)],
    selected: &[String],
    collector: &mut DiffCollector,
) {
    for name in selected {
        let path = child("/headers", &name.to_ascii_lowercase());
        match (
            crate::http::header_lookup(baseline, name),
            crate::http::header_lookup(candidate, name),
        ) {
            (Some(left), Some(right)) => {
                if left.trim() != right.trim() {
                    collector.push(
                        path,
                        "header",
                        left.to_owned(),
                        right.to_owned(),
                        format!("header {name} differs between baseline and candidate"),
                    );
                }
            }
            (Some(left), None) => collector.push(
                path,
                "missing",
                left.to_owned(),
                "<missing>",
                format!("candidate is missing header {name}"),
            ),
            (None, Some(right)) => collector.push(
                path,
                "extra",
                "<missing>",
                right.to_owned(),
                format!("candidate has an unexpected header {name}"),
            ),
            (None, None) => {}
        }
    }
}

/// Check one HTTP observation against the fixture's expectation.
pub fn check_http_expectation(
    expected: &ExpectedHttp,
    status: u16,
    headers: &[(String, String)],
    body: &JsonValue,
    collector: &mut DiffCollector,
) {
    diff_status(expected.status, status, collector);
    for (name, expected_value) in &expected.headers {
        let path = child("/headers", &name.to_ascii_lowercase());
        match crate::http::header_lookup(headers, name) {
            Some(actual_value) => {
                if let Some(expected_value) = expected_value {
                    if actual_value.trim() != expected_value.trim() {
                        collector.push(
                            path,
                            "header",
                            expected_value.clone(),
                            actual_value.to_owned(),
                            format!("header {name} differs from the fixture"),
                        );
                    }
                }
            }
            None => collector.push(
                path,
                "missing",
                expected_value
                    .clone()
                    .unwrap_or_else(|| "<present>".to_owned()),
                "<missing>",
                format!("response is missing header {name}"),
            ),
        }
    }
    if let Some(expected_body) = &expected.body {
        match expected.body_mode {
            MatchMode::Exact => diff_exact(expected_body, body, "/body", collector),
            MatchMode::Subset => diff_subset(expected_body, body, "/body", collector),
        }
    }
}

/// Compare two event sequences after their data has been normalized.
pub fn diff_event_sequences(
    baseline: &[ObservedEvent],
    candidate: &[ObservedEvent],
    collector: &mut DiffCollector,
) {
    if baseline.len() != candidate.len() {
        collector.push(
            "/events",
            "length",
            baseline.len().to_string(),
            candidate.len().to_string(),
            "event counts differ",
        );
    }
    for (index, (left, right)) in baseline.iter().zip(candidate.iter()).enumerate() {
        let path = format!("/events/{index}");
        if left.event != right.event {
            collector.push(
                child(&path, "event"),
                "event",
                left.event.clone(),
                right.event.clone(),
                "event names differ",
            );
        }
        if left.id != right.id {
            collector.push(
                child(&path, "id"),
                "id",
                option_render(&left.id),
                option_render(&right.id),
                "event ids differ",
            );
        }
        diff_exact(&left.data, &right.data, &child(&path, "data"), collector);
    }
}

/// Check the fixture's expected event list against one side's observation.
pub fn check_event_expectation(
    expected: &[ExpectedEvent],
    observed: &[ObservedEvent],
    collector: &mut DiffCollector,
) {
    for (index, expectation) in expected.iter().enumerate() {
        let path = format!("/events/{index}");
        let Some(event) = observed.get(index) else {
            collector.push(
                path,
                "missing",
                expectation
                    .event
                    .clone()
                    .unwrap_or_else(|| "<any>".to_owned()),
                "<missing>",
                "expected event was not observed",
            );
            continue;
        };
        if let Some(name) = &expectation.event {
            if &event.event != name {
                collector.push(
                    child(&path, "event"),
                    "event",
                    name.clone(),
                    event.event.clone(),
                    "event name differs from the fixture",
                );
            }
        }
        if let Some(id) = &expectation.id {
            if event.id.as_deref() != Some(id.as_str()) {
                collector.push(
                    child(&path, "id"),
                    "id",
                    id.clone(),
                    option_render(&event.id),
                    "event id differs from the fixture",
                );
            }
        }
        if let Some(data) = &expectation.data {
            match expectation.data_mode {
                MatchMode::Exact => {
                    diff_exact(data, &event.data, &child(&path, "data"), collector);
                }
                MatchMode::Subset => {
                    diff_subset(data, &event.data, &child(&path, "data"), collector);
                }
            }
        }
    }
}

fn option_render(value: &Option<String>) -> String {
    match value {
        Some(text) => JsonValue::String(text.clone()).to_compact(),
        None => "null".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_diff_reports_missing_extra_and_changed_paths() {
        let expected = JsonValue::parse(r#"{"a":1,"b":{"c":2},"list":[1,2]}"#).unwrap();
        let actual = JsonValue::parse(r#"{"a":9,"b":{},"list":[1],"extra":true}"#).unwrap();
        let mut collector = DiffCollector::default();
        diff_exact(&expected, &actual, "/body", &mut collector);
        let paths: Vec<_> = collector
            .into_vec()
            .into_iter()
            .map(|difference| (difference.path, difference.kind))
            .collect();
        assert!(paths.contains(&("/body/a".to_owned(), "body")));
        assert!(paths.contains(&("/body/b/c".to_owned(), "missing")));
        assert!(paths.contains(&("/body/list".to_owned(), "length")));
        assert!(paths.contains(&("/body/extra".to_owned(), "extra")));
    }

    #[test]
    fn subset_diff_ignores_extra_keys_at_every_level() {
        let expected = JsonValue::parse(r#"{"type":"token","nested":{"a":1}}"#).unwrap();
        let actual =
            JsonValue::parse(r#"{"type":"token","requestId":"x","nested":{"a":1,"b":2}}"#).unwrap();
        let mut collector = DiffCollector::default();
        diff_subset(&expected, &actual, "/data", &mut collector);
        assert!(collector.is_empty());
    }

    #[test]
    fn diff_is_bounded_and_marked_truncated() {
        let expected = JsonValue::Array(
            (0..100)
                .map(|value| JsonValue::from(value as i64))
                .collect(),
        );
        let actual = JsonValue::Array(
            (0..100)
                .map(|value| JsonValue::from(value as i64 + 1))
                .collect(),
        );
        let mut collector = DiffCollector::new(5);
        diff_exact(&expected, &actual, "/list", &mut collector);
        assert_eq!(collector.len(), 5);
        assert!(collector.truncated());
    }

    #[test]
    fn event_sequence_compares_names_ids_and_data() {
        let baseline = vec![
            ObservedEvent {
                event: "token".to_owned(),
                id: Some("1".to_owned()),
                data: JsonValue::parse(r#"{"type":"token","requestId":"<request-id:1>"}"#).unwrap(),
            },
            ObservedEvent {
                event: "done".to_owned(),
                id: Some("2".to_owned()),
                data: JsonValue::parse(r#"{"type":"done","requestId":"<request-id:1>"}"#).unwrap(),
            },
        ];
        let mut candidate = baseline.clone();
        candidate[0].id = Some("9".to_owned());
        candidate[1]
            .data
            .object_insert("requestId", JsonValue::from("<request-id:2>"));
        let mut collector = DiffCollector::default();
        diff_event_sequences(&baseline, &candidate, &mut collector);
        let paths: Vec<_> = collector
            .into_vec()
            .into_iter()
            .map(|difference| difference.path)
            .collect();
        assert!(paths.contains(&"/events/0/id".to_owned()));
        assert!(paths.contains(&"/events/1/data/requestId".to_owned()));
    }

    #[test]
    fn expectation_ignores_missing_optional_checks() {
        let expectation = ExpectedEvent {
            event: Some("done".to_owned()),
            id: None,
            data: Some(JsonValue::parse(r#"{"type":"done"}"#).unwrap()),
            data_mode: MatchMode::Subset,
        };
        let observed = vec![ObservedEvent {
            event: "done".to_owned(),
            id: Some("3".to_owned()),
            data: JsonValue::parse(r#"{"type":"done","requestId":"x"}"#).unwrap(),
        }];
        let mut collector = DiffCollector::default();
        check_event_expectation(&[expectation], &observed, &mut collector);
        assert!(collector.is_empty());
    }
}
