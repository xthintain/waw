//! Newline-delimited JSON stdio host.
//!
//! Mirrors `tui/src/host/stdio-host.ts`: one JSON object per line on stdin and
//! stdout (`HostInbound` / `HostOutbound` from `waw-contracts`). This is **not**
//! the 4-byte big-endian frame used by `waw-tools` / `bdy-core`.
//!
//! Behaviour preserved from Node:
//! - `ready` is the first line;
//! - blank and whitespace-only lines are ignored;
//! - CRLF is accepted (`readline({ crlfDelay: Infinity })`);
//! - a line that is not JSON answers `{"type":"error","message":"invalid json"}`
//!   and the host keeps reading;
//! - an unknown `type` answers `{"type":"error","message":"unknown type",
//!   "op":<type>}` unless the tag is not a string;
//! - each recognized message answers `ok` (with `op`, plus `result` for
//!   `compact` / `set_module`) or an `error`;
//! - `ping` answers `pong`;
//! - a backend exception is reported as an `error` line, not a dead host.
//!
//! One deliberate difference: Node's `feed.respond(undefined, …)` tolerates a
//! frame with missing fields, while this typed skeleton answers
//! `{"type":"error","message":"invalid frame","op":<type>}`. That is a
//! skeleton-level validation choice, recorded in the fixture README.

use std::future::Future;
use std::io;

use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{mpsc, watch};
use waw_contracts::{HostInbound, HostOutbound};

use crate::shutdown;

/// The result of one backend operation: `Ok` payload or a message for the
/// `error` line.
pub type BackendResult<T = ()> = Result<T, String>;

/// What the stdio host can do. The skeleton defaults every method to a no-op;
/// a real adapter forwards to the kernel feed with the same method names.
pub trait StdioBackend: Send {
    /// Resolve when the kernel is ready (Node awaits `session.ready` before
    /// processing the first inbound line).
    fn ready(&mut self) -> impl Future<Output = ()> + Send {
        async {}
    }

    fn run(&mut self, _prompt: String) -> BackendResult {
        Ok(())
    }

    fn queue(&mut self, _text: String) -> BackendResult {
        Ok(())
    }

    fn respond(&mut self, _id: String, _answer: String) -> BackendResult {
        Ok(())
    }

    fn cancel(&mut self) -> BackendResult {
        Ok(())
    }

    fn new_session(&mut self) -> BackendResult {
        Ok(())
    }

    /// `compact` always carries `result`; `null` is the Node default.
    fn compact(&mut self) -> BackendResult<Value> {
        Ok(Value::Null)
    }

    fn set_reasoning(&mut self, _effort: String) -> BackendResult {
        Ok(())
    }

    /// `None` omits `result`, matching an optional Node method.
    fn set_module(&mut self, _id: String, _enabled: bool) -> BackendResult<Option<Value>> {
        Ok(None)
    }
}

/// Backend with no kernel behind it.
#[derive(Debug, Default, Clone, Copy)]
pub struct NoopBackend;

impl StdioBackend for NoopBackend {}

/// Run the stdio host with no events and no external shutdown (EOF ends it).
pub async fn run_stdio<R, W, B>(input: R, output: W, backend: B) -> io::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
    B: StdioBackend,
{
    let (_events_tx, events_rx) = mpsc::unbounded_channel();
    // Held for the duration so the receiver does not observe a dropped sender
    // and treat it as a stop; only EOF ends this variant.
    let (_shutdown_tx, shutdown_rx) = watch::channel(false);
    run_stdio_with(input, output, backend, events_rx, shutdown_rx).await
}

/// Run the stdio host over an injected event source and shutdown signal.
///
/// Events are written as `{"type":"event","event":…}` lines; the shutdown
/// signal ends the loop even while stdin is still open (Node's SIGINT path).
pub async fn run_stdio_with<R, W, B>(
    input: R,
    output: W,
    mut backend: B,
    mut events: mpsc::UnboundedReceiver<Value>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> io::Result<()>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
    B: StdioBackend,
{
    let mut reader = BufReader::new(input);
    let mut writer = output;

    backend.ready().await;
    write_out(&mut writer, &HostOutbound::Ready).await?;

    let mut buffer = Vec::new();
    let mut events_open = true;
    loop {
        tokio::select! {
            _ = shutdown::wait(&mut shutdown_rx) => break,
            // A closed event source must disable its branch: an immediately
            // ready `None` would otherwise spin the loop while stdin is open.
            event = events.recv(), if events_open => match event {
                Some(event) => write_out(&mut writer, &HostOutbound::Event { event }).await?,
                None => events_open = false,
            },
            read = reader.read_until(b'\n', &mut buffer) => {
                let read = read?;
                if read == 0 {
                    break;
                }
                let line = std::mem::take(&mut buffer);
                if let Some(response) = handle_line(&line, &mut backend) {
                    write_out(&mut writer, &response).await?;
                }
            }
        }
    }
    writer.flush().await
}

/// Parse one raw line and produce at most one outbound message.
///
/// `None` means the line was blank and is ignored (Node's `readline` handler
/// returns before writing anything).
fn handle_line<B: StdioBackend>(raw: &[u8], backend: &mut B) -> Option<HostOutbound> {
    // Node reads UTF-8 with replacement; invalid bytes fail JSON.parse.
    let text = String::from_utf8_lossy(raw);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(match serde_json::from_str::<Value>(trimmed) {
        Err(_) => HostOutbound::Error {
            message: "invalid json".to_owned(),
            op: None,
        },
        Ok(value) => dispatch(value, backend),
    })
}

fn dispatch<B: StdioBackend>(value: Value, backend: &mut B) -> HostOutbound {
    let Some(object) = value.as_object() else {
        return unknown_type(None);
    };
    let Some(tag) = object.get("type").and_then(Value::as_str) else {
        return unknown_type(None);
    };
    let tag = tag.to_owned();
    match serde_json::from_value::<HostInbound>(value) {
        Ok(HostInbound::Unknown) => unknown_type(Some(tag)),
        Ok(message) => execute(message, backend),
        Err(_) => HostOutbound::Error {
            message: "invalid frame".to_owned(),
            op: Some(tag),
        },
    }
}

fn unknown_type(op: Option<String>) -> HostOutbound {
    HostOutbound::Error {
        message: "unknown type".to_owned(),
        op,
    }
}

fn execute<B: StdioBackend>(message: HostInbound, backend: &mut B) -> HostOutbound {
    let ok = |op: &str, result: Option<Value>| HostOutbound::Ok {
        op: op.to_owned(),
        result,
    };
    let error = |message: String| HostOutbound::Error { message, op: None };

    match message {
        HostInbound::Run { prompt } => backend
            .run(prompt)
            .map(|_| ok("run", None))
            .unwrap_or_else(error),
        HostInbound::Queue { text } => backend
            .queue(text)
            .map(|_| ok("queue", None))
            .unwrap_or_else(error),
        HostInbound::Respond { id, answer } => backend
            .respond(id, answer)
            .map(|_| ok("respond", None))
            .unwrap_or_else(error),
        HostInbound::Cancel => backend
            .cancel()
            .map(|_| ok("cancel", None))
            .unwrap_or_else(error),
        HostInbound::NewSession => backend
            .new_session()
            .map(|_| ok("new_session", None))
            .unwrap_or_else(error),
        HostInbound::Compact => backend
            .compact()
            .map(|result| ok("compact", Some(result)))
            .unwrap_or_else(error),
        HostInbound::SetReasoning { effort } => backend
            .set_reasoning(effort)
            .map(|_| ok("set_reasoning", None))
            .unwrap_or_else(error),
        HostInbound::SetModule { id, enabled } => backend
            .set_module(id, enabled)
            .map(|result| ok("set_module", result))
            .unwrap_or_else(error),
        HostInbound::Ping => HostOutbound::Pong,
        HostInbound::Unknown => unknown_type(None),
    }
}

async fn write_out<W>(writer: &mut W, message: &HostOutbound) -> io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let mut line = serde_json::to_vec(message)
        .map_err(|error| io::Error::other(format!("serialize host frame: {error}")))?;
    line.push(b'\n');
    writer.write_all(&line).await?;
    writer.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blank_lines_are_ignored_and_crlf_is_stripped() {
        let mut backend = NoopBackend;
        assert_eq!(handle_line(b"\r\n", &mut backend), None);
        assert_eq!(handle_line(b"   \n", &mut backend), None);
        assert_eq!(
            handle_line(b"  {\"type\":\"ping\"}\r\n", &mut backend),
            Some(HostOutbound::Pong)
        );
    }

    #[test]
    fn malformed_and_unknown_frames_are_reported_without_stopping() {
        let mut backend = NoopBackend;
        assert_eq!(
            handle_line(b"not json", &mut backend),
            Some(HostOutbound::Error {
                message: "invalid json".to_owned(),
                op: None,
            })
        );
        assert_eq!(
            handle_line(br#"{"type":"mystery"}"#, &mut backend),
            Some(HostOutbound::Error {
                message: "unknown type".to_owned(),
                op: Some("mystery".to_owned()),
            })
        );
        assert_eq!(
            handle_line(b"42", &mut backend),
            Some(HostOutbound::Error {
                message: "unknown type".to_owned(),
                op: None,
            })
        );
        assert_eq!(
            handle_line(br#"{"type":"respond","id":"only-id"}"#, &mut backend),
            Some(HostOutbound::Error {
                message: "invalid frame".to_owned(),
                op: Some("respond".to_owned()),
            })
        );
    }

    #[test]
    fn compact_defaults_to_a_null_result_and_set_module_omits_absent_results() {
        let mut backend = NoopBackend;
        assert_eq!(
            handle_line(br#"{"type":"compact"}"#, &mut backend),
            Some(HostOutbound::Ok {
                op: "compact".to_owned(),
                result: Some(json!(null)),
            })
        );
        assert_eq!(
            handle_line(
                br#"{"type":"set_module","id":"workflow","enabled":true}"#,
                &mut backend
            ),
            Some(HostOutbound::Ok {
                op: "set_module".to_owned(),
                result: None,
            })
        );
    }
}
