//! SSE / WebSocket side runners for the conformance harness.
//!
//! Each side (baseline, candidate) is executed independently with its own
//! placeholder registry, so generated ids/tokens never need to match literally
//! until normalization has mapped them. Partial progress is preserved on
//! timeout / early close so the report says how far a side got.

use std::time::Duration;

use crate::compare::ObservedEvent;
use crate::error::{Error, ErrorKind};
use crate::http::{BaseUrl, Headers, HttpRequest};
use crate::json::JsonValue;
use crate::normalize::{AppliedStats, Normalization, PlaceholderRegistry};
use crate::suite::{SseCase, WsCase};
use crate::ws::WsConnection;

#[derive(Debug)]
pub struct StreamSide {
    pub status: Option<u16>,
    pub content_type: Option<String>,
    pub events: Vec<ObservedEvent>,
    pub error: Option<Error>,
    pub normalization: AppliedStats,
    pub truncated: bool,
}

impl StreamSide {
    fn empty() -> Self {
        Self {
            status: None,
            content_type: None,
            events: Vec::new(),
            error: None,
            normalization: AppliedStats::default(),
            truncated: false,
        }
    }

    pub fn failed(&self) -> bool {
        self.error.is_some() || self.truncated
    }

    pub fn to_json(&self) -> JsonValue {
        let events = self
            .events
            .iter()
            .map(|event| {
                crate::json_obj! {
                    "event" => event.event.clone(),
                    "id" => event.id.clone(),
                    "data" => event.data.clone(),
                }
            })
            .collect::<Vec<_>>();
        crate::json_obj! {
            "status" => self.status.map(u64::from),
            "contentType" => self.content_type.clone(),
            "events" => events,
            "normalizationApplied" => self.normalization.describe(),
            "truncated" => self.truncated,
        }
    }
}

pub fn run_sse_side(
    base: &BaseUrl,
    case: &SseCase,
    normalization: &Normalization,
    timeout: Duration,
) -> StreamSide {
    let mut side = StreamSide::empty();
    let mut registry = PlaceholderRegistry::new();
    let client = crate::http::HttpClient::new(base.clone(), timeout);
    let mut request = HttpRequest::new("GET", case.path.clone());
    request.headers = case.headers.clone();
    if !request
        .headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("accept"))
    {
        request
            .headers
            .push(("Accept".to_owned(), "text/event-stream".to_owned()));
    }

    let mut stream = match client.open_stream(&request) {
        Ok(stream) => stream,
        Err(error) => {
            side.error = Some(error);
            return side;
        }
    };
    side.status = Some(stream.status);
    side.content_type = stream.header("content-type").map(str::to_owned);
    if stream.status != 200 {
        side.error = Some(Error::protocol(format!(
            "SSE endpoint returned HTTP {}",
            stream.status
        )));
        return side;
    }

    let collected = match crate::sse::collect(
        &mut stream,
        case.expected.read_limit(),
        case.expected.stop_event.as_deref(),
    ) {
        Ok(collected) => collected,
        Err(error) => {
            side.error = Some(error);
            return side;
        }
    };
    if collected.timed_out {
        side.truncated = true;
        side.error = Some(Error::timeout(format!(
            "SSE stream timed out after {} event(s)",
            collected.events.len()
        )));
    } else if collected.eof_before_expected {
        side.truncated = true;
        side.error = Some(Error::protocol(format!(
            "SSE stream closed after {} event(s)",
            collected.events.len()
        )));
    }

    for event in collected.events {
        let data = if event.data.is_empty() {
            JsonValue::Null
        } else {
            match JsonValue::parse(&event.data) {
                Ok(value) => value,
                Err(error) => {
                    side.error = Some(Error::protocol(format!(
                        "SSE data for event {:?} is not JSON: {error}",
                        event.event
                    )));
                    break;
                }
            }
        };
        let mut data = data;
        let applied = normalization.apply_json(&mut data, &mut registry);
        side.normalization.merge(applied);
        side.events.push(ObservedEvent {
            event: event.event,
            id: event.id,
            data,
        });
    }
    side
}

pub fn run_ws_side(
    base: &BaseUrl,
    case: &WsCase,
    normalization: &Normalization,
    timeout: Duration,
) -> StreamSide {
    let mut side = StreamSide::empty();
    let mut registry = PlaceholderRegistry::new();
    let mut connection = match WsConnection::connect(base, &case.path, &case.headers, timeout) {
        Ok(connection) => connection,
        Err(error) => {
            side.error = Some(error);
            return side;
        }
    };
    for message in &case.send {
        if let Err(error) = connection.send_json(message) {
            side.error = Some(error);
            return side;
        }
    }

    let collected = match connection.collect(
        case.expected.read_limit(),
        case.expected.stop_event.as_deref(),
    ) {
        Ok(collected) => collected,
        Err(error) => {
            side.error = Some(error);
            return side;
        }
    };
    if collected.timed_out {
        side.truncated = true;
        side.error = Some(Error::timeout(format!(
            "websocket stream timed out after {} message(s)",
            collected.messages.len()
        )));
    } else if collected.closed && collected.messages.len() < case.expected.read_limit() {
        side.truncated = true;
        side.error = Some(Error::protocol(format!(
            "websocket closed after {} message(s)",
            collected.messages.len()
        )));
    }

    for mut message in collected.messages {
        let applied = normalization.apply_json(&mut message, &mut registry);
        side.normalization.merge(applied);
        let event = message
            .object_get("type")
            .and_then(JsonValue::as_str)
            .map(str::to_owned);
        let Some(event) = event else {
            side.error = Some(Error::protocol(
                "websocket message is missing a string `type` field",
            ));
            break;
        };
        let id = case
            .id_field
            .as_deref()
            .and_then(|pointer| message.pointer(pointer))
            .map(|value| match value {
                JsonValue::String(text) => text.clone(),
                other => other.to_compact(),
            });
        side.events.push(ObservedEvent {
            event,
            id,
            data: message,
        });
    }
    side
}

/// Headers recorded in the report for a stream request (secrets redacted).
pub fn recorded_headers(headers: &Headers) -> JsonValue {
    let entries = headers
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
    JsonValue::Object(entries)
}

/// Best-effort distinction between "the side is broken" and "the side merely
/// timed out"; both make the case an error.
pub fn error_kind(error: &Error) -> &'static str {
    match error.kind {
        ErrorKind::Timeout => "timeout",
        _ => error.kind_str(),
    }
}
