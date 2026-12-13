//! Versioned suite fixture format (`waw-conformance-suite/1`).
//!
//! A suite is pure data: endpoints, selected headers, expected bodies, stream
//! event expectations, and the finite normalization rules. Unknown keys and
//! unknown case kinds are rejected at load time so a fixture cannot silently
//! skip a check it meant to run.

use std::collections::HashMap;

use crate::error::Error;
use crate::http::Headers;
use crate::json::JsonValue;
use crate::normalize::Normalization;

pub const SUITE_SCHEMA_V1: &str = "waw-conformance-suite/1";

#[derive(Debug, Clone)]
pub struct Suite {
    pub name: String,
    pub description: Option<String>,
    pub normalization: Normalization,
    pub cases: Vec<Case>,
    /// Default per-request deadline for every case unless overridden.
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub enum Case {
    Http(HttpCase),
    Sequence(SequenceCase),
    Sse(SseCase),
    Ws(WsCase),
}

impl Case {
    pub fn name(&self) -> &str {
        match self {
            Self::Http(case) => &case.name,
            Self::Sequence(case) => &case.name,
            Self::Sse(case) => &case.name,
            Self::Ws(case) => &case.name,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Http(_) => "http",
            Self::Sequence(_) => "http-sequence",
            Self::Sse(_) => "sse",
            Self::Ws(_) => "ws",
        }
    }

    pub fn timeout_ms(&self, default: u64) -> u64 {
        let explicit = match self {
            Self::Http(case) => case.timeout_ms,
            Self::Sequence(case) => case.timeout_ms,
            Self::Sse(case) => case.timeout_ms,
            Self::Ws(case) => case.timeout_ms,
        };
        explicit.unwrap_or(default)
    }
}

#[derive(Debug, Clone)]
pub struct HttpCase {
    pub name: String,
    pub method: String,
    pub path: String,
    pub headers: Headers,
    pub body: Option<JsonValue>,
    pub expected: Option<ExpectedHttp>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct SequenceCase {
    pub name: String,
    pub steps: Vec<SequenceStep>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct SequenceStep {
    pub name: String,
    pub method: String,
    pub path: String,
    pub headers: Headers,
    pub body: Option<JsonValue>,
    pub capture: Vec<Capture>,
    pub expected: Option<ExpectedHttp>,
}

#[derive(Debug, Clone)]
pub struct Capture {
    pub variable: String,
    pub pointer: String,
}

#[derive(Debug, Clone)]
pub struct SseCase {
    pub name: String,
    pub path: String,
    pub headers: Headers,
    pub expected: StreamExpectation,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct WsCase {
    pub name: String,
    pub path: String,
    pub headers: Headers,
    pub send: Vec<JsonValue>,
    pub expected: StreamExpectation,
    /// JSON pointer (relative to each message) used as the event's transport
    /// "id" for sequence comparison, e.g. `/callId`. SSE ids come from the
    /// `id:` field instead.
    pub id_field: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct StreamExpectation {
    pub events: Vec<ExpectedEvent>,
    pub stop_event: Option<String>,
    /// Number of events to read. Defaults to `events.len()`.
    pub max_events: Option<usize>,
}

impl StreamExpectation {
    pub fn read_limit(&self) -> usize {
        self.max_events.unwrap_or(self.events.len())
    }
}

#[derive(Debug, Clone)]
pub struct ExpectedEvent {
    /// `event:` name for SSE, JSON `type` for WS. `None` matches any name.
    pub event: Option<String>,
    /// SSE `id:` value (or the WS `idField` value). `None` matches any id.
    pub id: Option<String>,
    pub data: Option<JsonValue>,
    pub data_mode: MatchMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchMode {
    Exact,
    Subset,
}

#[derive(Debug, Clone)]
pub struct ExpectedHttp {
    pub status: u16,
    /// Header name → `Some(value)` for a literal value, `None` for
    /// "must be present; value is generated/normalized".
    pub headers: Vec<(String, Option<String>)>,
    pub body: Option<JsonValue>,
    pub body_mode: MatchMode,
}

impl Suite {
    pub fn parse(value: &JsonValue) -> Result<Self, Error> {
        Self::parse_inner(value).map_err(Error::config)
    }

    pub fn from_json_str(source: &str) -> Result<Self, Error> {
        let value = JsonValue::parse(source)?;
        Self::parse(&value)
    }

    pub fn load(path: &std::path::Path) -> Result<Self, Error> {
        let source = std::fs::read_to_string(path)
            .map_err(|error| Error::config(format!("read {}: {error}", path.display())))?;
        Self::from_json_str(&source)
    }

    fn parse_inner(value: &JsonValue) -> Result<Self, String> {
        let object = as_object(value, "suite")?;
        reject_unknown_keys(
            object,
            &[
                "schema",
                "name",
                "description",
                "normalization",
                "timeoutMs",
                "cases",
            ],
            "suite",
        )?;
        let schema = required_str(value, "schema", "suite")?;
        if schema != SUITE_SCHEMA_V1 {
            return Err(format!(
                "suite.schema must be {SUITE_SCHEMA_V1:?}, got {schema:?}"
            ));
        }
        let name = required_str(value, "name", "suite")?.to_owned();
        let description = optional_str(value, "description", "suite")?.map(str::to_owned);
        let timeout_ms = optional_u64(value, "timeoutMs", "suite")?;
        let normalization_value = value
            .object_get("normalization")
            .ok_or_else(|| "suite.normalization is required".to_owned())?;
        let normalization = Normalization::parse(normalization_value)?;
        let cases_value = value
            .object_get("cases")
            .ok_or_else(|| "suite.cases is required".to_owned())?;
        let case_values = cases_value
            .as_array()
            .ok_or_else(|| "suite.cases must be an array".to_owned())?;
        if case_values.is_empty() {
            return Err("suite.cases must not be empty".to_owned());
        }

        let mut cases = Vec::new();
        let mut seen_names = Vec::new();
        for (index, case_value) in case_values.iter().enumerate() {
            let case = parse_case(case_value, index)?;
            if seen_names.contains(&case.name().to_owned()) {
                return Err(format!("duplicate case name: {}", case.name()));
            }
            seen_names.push(case.name().to_owned());
            cases.push(case);
        }

        Ok(Self {
            name,
            description,
            normalization,
            cases,
            timeout_ms,
        })
    }
}

fn parse_case(value: &JsonValue, index: usize) -> Result<Case, String> {
    let context = format!("cases[{index}]");
    let object = as_object(value, &context)?;
    let kind = required_str(value, "kind", &context)?;
    match kind {
        "http" => parse_http_case(value, object, &context).map(Case::Http),
        "http-sequence" => parse_sequence_case(value, object, &context).map(Case::Sequence),
        "sse" => parse_sse_case(value, object, &context).map(Case::Sse),
        "ws" => parse_ws_case(value, object, &context).map(Case::Ws),
        other => Err(format!(
            "{context}.kind is not part of {SUITE_SCHEMA_V1}: {other}"
        )),
    }
}

fn parse_http_case(
    value: &JsonValue,
    object: &[(String, JsonValue)],
    context: &str,
) -> Result<HttpCase, String> {
    reject_unknown_keys(
        object,
        &[
            "kind",
            "name",
            "method",
            "path",
            "headers",
            "jsonBody",
            "expected",
            "timeoutMs",
        ],
        context,
    )?;
    let name = required_str(value, "name", context)?.to_owned();
    let method = optional_str(value, "method", context)?
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let path = required_str(value, "path", context)?.to_owned();
    let headers = parse_headers(value.object_get("headers"), context)?;
    let body = value.object_get("jsonBody").cloned();
    let expected = parse_expected_http(value.object_get("expected"), context)?;
    let timeout_ms = optional_u64(value, "timeoutMs", context)?;
    Ok(HttpCase {
        name,
        method,
        path,
        headers,
        body,
        expected,
        timeout_ms,
    })
}

fn parse_sequence_case(
    value: &JsonValue,
    object: &[(String, JsonValue)],
    context: &str,
) -> Result<SequenceCase, String> {
    reject_unknown_keys(object, &["kind", "name", "steps", "timeoutMs"], context)?;
    let name = required_str(value, "name", context)?.to_owned();
    let timeout_ms = optional_u64(value, "timeoutMs", context)?;
    let steps_value = value
        .object_get("steps")
        .ok_or_else(|| format!("{context}.steps is required"))?;
    let step_values = steps_value
        .as_array()
        .ok_or_else(|| format!("{context}.steps must be an array"))?;
    if step_values.is_empty() {
        return Err(format!("{context}.steps must not be empty"));
    }
    let mut steps = Vec::new();
    for (index, step_value) in step_values.iter().enumerate() {
        let step_context = format!("{context}.steps[{index}]");
        let step_object = as_object(step_value, &step_context)?;
        reject_unknown_keys(
            step_object,
            &[
                "name", "method", "path", "headers", "jsonBody", "capture", "expected",
            ],
            &step_context,
        )?;
        let step_name = optional_str(step_value, "name", &step_context)?
            .map(str::to_owned)
            .unwrap_or_else(|| format!("step-{}", index + 1));
        let method = optional_str(step_value, "method", &step_context)?
            .unwrap_or("GET")
            .to_ascii_uppercase();
        let path = required_str(step_value, "path", &step_context)?.to_owned();
        let headers = parse_headers(step_value.object_get("headers"), &step_context)?;
        let body = step_value.object_get("jsonBody").cloned();
        let capture = parse_capture(step_value.object_get("capture"), &step_context)?;
        let expected = parse_expected_http(step_value.object_get("expected"), &step_context)?;
        steps.push(SequenceStep {
            name: step_name,
            method,
            path,
            headers,
            body,
            capture,
            expected,
        });
    }
    Ok(SequenceCase {
        name,
        steps,
        timeout_ms,
    })
}

fn parse_sse_case(
    value: &JsonValue,
    object: &[(String, JsonValue)],
    context: &str,
) -> Result<SseCase, String> {
    reject_unknown_keys(
        object,
        &["kind", "name", "path", "headers", "expected", "timeoutMs"],
        context,
    )?;
    let name = required_str(value, "name", context)?.to_owned();
    let path = required_str(value, "path", context)?.to_owned();
    let headers = parse_headers(value.object_get("headers"), context)?;
    let expected_value = value
        .object_get("expected")
        .ok_or_else(|| format!("{context}.expected is required"))?;
    let expected = parse_stream_expectation(expected_value, context)?;
    let timeout_ms = optional_u64(value, "timeoutMs", context)?;
    Ok(SseCase {
        name,
        path,
        headers,
        expected,
        timeout_ms,
    })
}

fn parse_ws_case(
    value: &JsonValue,
    object: &[(String, JsonValue)],
    context: &str,
) -> Result<WsCase, String> {
    reject_unknown_keys(
        object,
        &[
            "kind",
            "name",
            "path",
            "headers",
            "send",
            "expected",
            "idField",
            "timeoutMs",
        ],
        context,
    )?;
    let name = required_str(value, "name", context)?.to_owned();
    let path = required_str(value, "path", context)?.to_owned();
    let headers = parse_headers(value.object_get("headers"), context)?;
    let send = match value.object_get("send") {
        Some(send_value) => send_value
            .as_array()
            .ok_or_else(|| format!("{context}.send must be an array"))?
            .to_vec(),
        None => Vec::new(),
    };
    let expected_value = value
        .object_get("expected")
        .ok_or_else(|| format!("{context}.expected is required"))?;
    let expected = parse_stream_expectation(expected_value, context)?;
    let id_field = optional_str(value, "idField", context)?.map(str::to_owned);
    if let Some(field) = &id_field {
        if !field.starts_with('/') {
            return Err(format!("{context}.idField must be a JSON pointer"));
        }
    }
    let timeout_ms = optional_u64(value, "timeoutMs", context)?;
    Ok(WsCase {
        name,
        path,
        headers,
        send,
        expected,
        id_field,
        timeout_ms,
    })
}

fn parse_stream_expectation(value: &JsonValue, context: &str) -> Result<StreamExpectation, String> {
    let object = as_object(value, &format!("{context}.expected"))?;
    reject_unknown_keys(
        object,
        &["events", "stopEvent", "maxEvents"],
        &format!("{context}.expected"),
    )?;
    let events_value = value
        .object_get("events")
        .ok_or_else(|| format!("{context}.expected.events is required"))?;
    let event_values = events_value
        .as_array()
        .ok_or_else(|| format!("{context}.expected.events must be an array"))?;
    if event_values.is_empty() {
        return Err(format!("{context}.expected.events must not be empty"));
    }
    let mut events = Vec::new();
    for (index, event_value) in event_values.iter().enumerate() {
        let event_context = format!("{context}.expected.events[{index}]");
        let event_object = as_object(event_value, &event_context)?;
        reject_unknown_keys(
            event_object,
            &["event", "id", "data", "match"],
            &event_context,
        )?;
        let event = optional_str(event_value, "event", &event_context)?.map(str::to_owned);
        let id = optional_str(event_value, "id", &event_context)?.map(str::to_owned);
        let data = event_value.object_get("data").cloned();
        let data_mode = parse_match_mode(event_value, &event_context)?;
        events.push(ExpectedEvent {
            event,
            id,
            data,
            data_mode,
        });
    }
    let stop_event = optional_str(value, "stopEvent", context)?.map(str::to_owned);
    let max_events = optional_u64(value, "maxEvents", context)?
        .map(|value| usize::try_from(value).map_err(|_| "maxEvents is too large".to_owned()))
        .transpose()?;
    Ok(StreamExpectation {
        events,
        stop_event,
        max_events,
    })
}

fn parse_expected_http(
    value: Option<&JsonValue>,
    context: &str,
) -> Result<Option<ExpectedHttp>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    let expected_context = format!("{context}.expected");
    let object = as_object(value, &expected_context)?;
    reject_unknown_keys(
        object,
        &["status", "headers", "jsonBody", "match"],
        &expected_context,
    )?;
    let status = value
        .object_get("status")
        .and_then(JsonValue::as_u64)
        .and_then(|status| u16::try_from(status).ok())
        .ok_or_else(|| format!("{expected_context}.status must be an HTTP status integer"))?;
    let mut headers = Vec::new();
    if let Some(headers_value) = value.object_get("headers") {
        let header_object = as_object(headers_value, &format!("{expected_context}.headers"))?;
        for (name, header_value) in header_object {
            let expected_value = if header_value.is_null() {
                None
            } else if let Some(text) = header_value.as_str() {
                Some(text.to_owned())
            } else {
                return Err(format!(
                    "{expected_context}.headers.{name} must be a string or null"
                ));
            };
            headers.push((name.clone(), expected_value));
        }
    }
    let body = value.object_get("jsonBody").cloned();
    let body_mode = parse_match_mode(value, &expected_context)?;
    Ok(Some(ExpectedHttp {
        status,
        headers,
        body,
        body_mode,
    }))
}

fn parse_match_mode(value: &JsonValue, context: &str) -> Result<MatchMode, String> {
    match optional_str(value, "match", context)? {
        None | Some("exact") => Ok(MatchMode::Exact),
        Some("subset") => Ok(MatchMode::Subset),
        Some(other) => Err(format!(
            "{context}.match must be \"exact\" or \"subset\", got {other:?}"
        )),
    }
}

fn parse_capture(value: Option<&JsonValue>, context: &str) -> Result<Vec<Capture>, String> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let object = as_object(value, &format!("{context}.capture"))?;
    let mut captures = Vec::new();
    for (variable, pointer_value) in object {
        let pointer = pointer_value
            .as_str()
            .ok_or_else(|| format!("{context}.capture.{variable} must be a JSON pointer string"))?;
        if !pointer.starts_with('/') {
            return Err(format!(
                "{context}.capture.{variable} must start with '/', got {pointer:?}"
            ));
        }
        captures.push(Capture {
            variable: variable.clone(),
            pointer: pointer.to_owned(),
        });
    }
    Ok(captures)
}

fn parse_headers(value: Option<&JsonValue>, context: &str) -> Result<Headers, String> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let object = as_object(value, &format!("{context}.headers"))?;
    let mut headers = Vec::new();
    for (name, header_value) in object {
        let text = header_value
            .as_str()
            .ok_or_else(|| format!("{context}.headers.{name} must be a string"))?;
        headers.push((name.clone(), text.to_owned()));
    }
    Ok(headers)
}

fn as_object<'a>(value: &'a JsonValue, context: &str) -> Result<&'a [(String, JsonValue)], String> {
    value
        .as_object()
        .ok_or_else(|| format!("{context} must be a JSON object"))
}

fn required_str<'a>(value: &'a JsonValue, key: &str, context: &str) -> Result<&'a str, String> {
    value
        .object_get(key)
        .and_then(JsonValue::as_str)
        .ok_or_else(|| format!("{context}.{key} must be a string"))
}

fn optional_str<'a>(
    value: &'a JsonValue,
    key: &str,
    context: &str,
) -> Result<Option<&'a str>, String> {
    match value.object_get(key) {
        None => Ok(None),
        Some(inner) => inner
            .as_str()
            .map(Some)
            .ok_or_else(|| format!("{context}.{key} must be a string")),
    }
}

fn optional_u64(value: &JsonValue, key: &str, context: &str) -> Result<Option<u64>, String> {
    match value.object_get(key) {
        None => Ok(None),
        Some(inner) => inner
            .as_u64()
            .map(Some)
            .ok_or_else(|| format!("{context}.{key} must be a non-negative integer")),
    }
}

fn reject_unknown_keys(
    object: &[(String, JsonValue)],
    allowed: &[&str],
    context: &str,
) -> Result<(), String> {
    for (key, _) in object {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("{context} has an unknown key: {key}"));
        }
    }
    Ok(())
}

/// Replace `{{variable}}` occurrences in every string of a JSON value.
pub fn substitute_json(
    value: &JsonValue,
    variables: &HashMap<String, String>,
) -> Result<JsonValue, Error> {
    match value {
        JsonValue::String(text) => Ok(JsonValue::String(substitute_text(text, variables)?)),
        JsonValue::Array(items) => Ok(JsonValue::Array(
            items
                .iter()
                .map(|item| substitute_json(item, variables))
                .collect::<Result<_, _>>()?,
        )),
        JsonValue::Object(entries) => Ok(JsonValue::Object(
            entries
                .iter()
                .map(|(key, item)| Ok((key.clone(), substitute_json(item, variables)?)))
                .collect::<Result<_, Error>>()?,
        )),
        other => Ok(other.clone()),
    }
}

pub fn substitute_text(text: &str, variables: &HashMap<String, String>) -> Result<String, Error> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let end = after
            .find("}}")
            .ok_or_else(|| Error::config(format!("unterminated variable in {text:?}")))?;
        let name = &after[..end];
        let value = variables.get(name).ok_or_else(|| {
            Error::config(format!("variable {name:?} is not captured before use"))
        })?;
        out.push_str(value);
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMAL: &str = r#"{
        "schema": "waw-conformance-suite/1",
        "name": "unit",
        "normalization": {"schema": "waw-conformance-normalization/1"},
        "cases": [{"kind": "http", "name": "health", "path": "/health",
                   "expected": {"status": 200}}]
    }"#;

    #[test]
    fn parses_a_minimal_http_suite() {
        let suite = Suite::from_json_str(MINIMAL).unwrap();
        assert_eq!(suite.name, "unit");
        assert_eq!(suite.cases.len(), 1);
        assert_eq!(suite.cases[0].name(), "health");
        assert_eq!(suite.cases[0].kind(), "http");
    }

    #[test]
    fn rejects_unknown_schema_kind_and_keys() {
        for (source, needle) in [
            (
                MINIMAL.replace("waw-conformance-suite/1", "waw-conformance-suite/2"),
                "schema",
            ),
            (MINIMAL.replace("\"http\"", "\"grpc\""), "kind"),
            (
                MINIMAL.replace("\"name\": \"unit\"", "\"name\": \"unit\", \"extra\": 1"),
                "extra",
            ),
        ] {
            let error = Suite::from_json_str(&source).unwrap_err();
            assert!(error.message.contains(needle), "{}", error.message);
        }
    }

    #[test]
    fn rejects_duplicate_case_names_and_empty_cases() {
        let duplicate = MINIMAL.replace(
            r#"{"kind": "http", "name": "health", "path": "/health",
                   "expected": {"status": 200}}"#,
            r#"{"kind": "http", "name": "health", "path": "/a"},
               {"kind": "http", "name": "health", "path": "/b"}"#,
        );
        assert!(Suite::from_json_str(&duplicate).is_err());
        let empty = MINIMAL.replace(
            r#"[{"kind": "http", "name": "health", "path": "/health",
                   "expected": {"status": 200}}]"#,
            "[]",
        );
        assert!(Suite::from_json_str(&empty).is_err());
    }

    #[test]
    fn parses_sequence_capture_and_stream_cases() {
        let source = r#"{
            "schema": "waw-conformance-suite/1",
            "name": "full",
            "normalization": {"schema": "waw-conformance-normalization/1",
                "jsonRules":[{"pointer":"/accessToken","kind":"token"}]},
            "cases": [
                {"kind": "http-sequence", "name": "auth", "steps": [
                    {"name": "register", "method": "POST", "path": "/register",
                     "jsonBody": {"email": "a@b"},
                     "capture": {"token": "/accessToken"},
                     "expected": {"status": 201, "headers": {"content-type": "application/json"}}}
                ]},
                {"kind": "sse", "name": "events", "path": "/events",
                 "expected": {"events": [{"event": "token", "id": "1", "data": {"type": "token"}}],
                              "stopEvent": "done"}},
                {"kind": "ws", "name": "agent", "path": "/agent", "idField": "/callId",
                 "send": [{"type": "run"}],
                 "expected": {"events": [{"event": "tool_call", "id": "session",
                                          "data": {"type": "tool_call"}, "match": "subset"}]}}
            ]
        }"#;
        let suite = Suite::from_json_str(source).unwrap();
        assert_eq!(suite.cases.len(), 3);
        let Case::Sequence(sequence) = &suite.cases[0] else {
            panic!("expected sequence");
        };
        assert_eq!(sequence.steps[0].capture[0].variable, "token");
        let Case::Ws(ws) = &suite.cases[2] else {
            panic!("expected ws");
        };
        assert_eq!(ws.id_field.as_deref(), Some("/callId"));
        assert_eq!(ws.expected.read_limit(), 1);
    }

    #[test]
    fn substitution_replaces_every_string_and_rejects_unknowns() {
        let mut variables = HashMap::new();
        variables.insert("token".to_owned(), "abc".to_owned());
        let value = JsonValue::parse(r#"{"a":"Bearer {{token}}","b":["{{token}}",1]}"#).unwrap();
        let substituted = substitute_json(&value, &variables).unwrap();
        assert_eq!(
            substituted,
            JsonValue::parse(r#"{"a":"Bearer abc","b":["abc",1]}"#).unwrap()
        );
        let unknown = JsonValue::parse(r#"{"a":"{{missing}}"}"#).unwrap();
        assert!(substitute_json(&unknown, &variables).is_err());
    }
}
