//! Server-Sent Events parser and collector.
//!
//! The TUI host's `EventHub` writes one SSE frame per kernel event with an
//! `event:` name and a monotonic `id:` (see `tui/src/host/event-hub.ts`), so
//! conformance compares the triple `(event name, id, data)` in order. The
//! parser follows the EventSource dispatch rules: multiple `data:` lines join
//! with `\n`, a blank line dispatches, and the last `id:` persists across
//! frames until the stream resets it.

use crate::error::{Error, ErrorKind};
use crate::http::HttpStream;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    /// `event:` name, `"message"` when absent (the EventSource default).
    pub event: String,
    /// `id:` associated with the frame, inherited from the last explicit id.
    pub id: Option<String>,
    /// Joined `data:` payload exactly as the wire carried it.
    pub data: String,
}

#[derive(Debug, Clone)]
pub struct SseParser {
    event: Option<String>,
    last_id: Option<String>,
    data: Vec<String>,
}

impl Default for SseParser {
    fn default() -> Self {
        Self::new()
    }
}

impl SseParser {
    pub fn new() -> Self {
        Self {
            event: None,
            last_id: None,
            data: Vec::new(),
        }
    }

    /// Feed one line (without its trailing newline). Returns a dispatched
    /// event on a blank line, `None` otherwise.
    pub fn push_line(&mut self, line: &str) -> Option<SseEvent> {
        if line.is_empty() {
            return self.dispatch();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => self.event = Some(value.to_owned()),
            "id" => {
                if !value.contains('\0') {
                    self.last_id = Some(value.to_owned());
                }
            }
            "data" => self.data.push(value.to_owned()),
            // `retry` and unknown fields do not affect the compared sequence.
            _ => {}
        }
        None
    }

    /// Flush a pending frame at EOF, as EventSource does.
    pub fn finish(&mut self) -> Option<SseEvent> {
        self.dispatch()
    }

    fn dispatch(&mut self) -> Option<SseEvent> {
        if self.data.is_empty() && self.event.is_none() && self.last_id.is_none() {
            return None;
        }
        if self.data.is_empty() {
            // A frame with only `event:` / `id:` carries no payload; drop it
            // but reset the frame-local event name.
            self.event = None;
            return None;
        }
        let event = SseEvent {
            event: self.event.take().unwrap_or_else(|| "message".to_owned()),
            id: self.last_id.clone(),
            data: self.data.join("\n"),
        };
        self.data.clear();
        Some(event)
    }
}

/// Outcome of reading an SSE stream. Partial data survives a deadline so the
/// report can show how far the candidate got before hanging.
#[derive(Debug, Clone)]
pub struct SseCollection {
    pub events: Vec<SseEvent>,
    pub eof_before_expected: bool,
    pub timed_out: bool,
}

impl SseCollection {
    pub fn complete(&self) -> bool {
        !self.eof_before_expected && !self.timed_out
    }
}

/// Read frames until `max_events` arrive (when non-zero), `stop_event` is seen,
/// EOF, or the socket deadline expires.
pub fn collect(
    stream: &mut HttpStream,
    max_events: usize,
    stop_event: Option<&str>,
) -> Result<SseCollection, Error> {
    let mut parser = SseParser::new();
    let mut events = Vec::new();
    let mut line = String::new();
    let mut eof_before_expected = false;
    let mut timed_out = false;
    let mut stopped = false;
    let mut eof = false;

    loop {
        line.clear();
        let read = match stream.read_line(&mut line) {
            Ok(read) => read,
            Err(error) if error.kind == ErrorKind::Timeout => {
                timed_out = true;
                break;
            }
            Err(error) => return Err(error),
        };
        if read == 0 {
            eof = true;
            if max_events != 0 && events.len() < max_events {
                eof_before_expected = true;
            }
            break;
        }
        let trimmed = line.trim_end_matches(['\n', '\r']);
        if let Some(event) = parser.push_line(trimmed) {
            let is_stop = stop_event.is_some_and(|name| name == event.event);
            events.push(event);
            if is_stop || (max_events != 0 && events.len() >= max_events) {
                stopped = true;
                break;
            }
        }
    }

    if eof && !stopped {
        if let Some(event) = parser.finish() {
            events.push(event);
        }
    }

    Ok(SseCollection {
        events,
        eof_before_expected,
        timed_out,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_multiple_data_lines_and_defaults_event_name() {
        let mut parser = SseParser::new();
        assert!(parser.push_line(": comment").is_none());
        assert!(parser.push_line("event: token").is_none());
        assert!(parser.push_line("id: 2").is_none());
        assert!(parser.push_line("data: {\"a\":").is_none());
        assert!(parser.push_line("data: 1}").is_none());
        let event = parser.push_line("").expect("dispatch");
        assert_eq!(event.event, "token");
        assert_eq!(event.id.as_deref(), Some("2"));
        assert_eq!(event.data, "{\"a\":\n1}");

        assert!(parser.push_line("data: hello").is_none());
        let event = parser.push_line("").expect("dispatch");
        assert_eq!(event.event, "message");
        assert_eq!(event.id.as_deref(), Some("2"));
    }

    #[test]
    fn blank_frames_do_not_dispatch() {
        let mut parser = SseParser::new();
        assert!(parser.push_line("").is_none());
        assert!(parser.push_line("event: ping").is_none());
        assert!(parser.push_line("").is_none());
        assert!(parser.push_line("data: x").is_none());
        let event = parser.push_line("").unwrap();
        assert_eq!(event.id, None);
        assert_eq!(event.data, "x");
    }

    #[test]
    fn finish_flushes_unterminated_frame() {
        let mut parser = SseParser::new();
        parser.push_line("id: 9");
        parser.push_line("data: tail");
        let event = parser.finish().expect("flushed");
        assert_eq!(event.id.as_deref(), Some("9"));
        assert_eq!(event.data, "tail");
        assert!(parser.finish().is_none());
    }
}
