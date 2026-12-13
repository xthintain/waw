//! Stdio host: fixture replay, JSONL framing, malformed frames, ping/pong,
//! event forwarding, and shutdown.

use std::collections::VecDeque;
use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader, ReadBuf};
use tokio::sync::{mpsc, watch};

use waw_host::{run_stdio, run_stdio_with, shutdown, NoopBackend, StdioBackend};

/// Reads one chunk per `poll_read` so a line can arrive in pieces.
struct ChunkReader {
    chunks: VecDeque<Vec<u8>>,
    position: usize,
}

impl ChunkReader {
    fn new(chunks: Vec<Vec<u8>>) -> Self {
        Self {
            chunks: VecDeque::from(chunks),
            position: 0,
        }
    }
}

impl AsyncRead for ChunkReader {
    fn poll_read(
        mut self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        loop {
            let Some(front) = self.chunks.front() else {
                return Poll::Ready(Ok(()));
            };
            if self.position >= front.len() {
                self.chunks.pop_front();
                self.position = 0;
                continue;
            }
            let take = (front.len() - self.position).min(buf.remaining());
            if take == 0 {
                return Poll::Ready(Ok(()));
            }
            let slice = front[self.position..self.position + take].to_vec();
            buf.put_slice(&slice);
            self.position += take;
            return Poll::Ready(Ok(()));
        }
    }
}

/// Never yields input; used to prove shutdown does not wait for stdin.
struct PendingReader;

impl AsyncRead for PendingReader {
    fn poll_read(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        _buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Poll::Pending
    }
}

#[derive(Default, Clone)]
struct RecordingBackend {
    calls: Arc<Mutex<Vec<String>>>,
}

impl RecordingBackend {
    fn record(&self, line: String) {
        self.calls.lock().expect("calls").push(line);
    }
}

impl StdioBackend for RecordingBackend {
    fn run(&mut self, prompt: String) -> Result<(), String> {
        self.record(format!("run:{prompt}"));
        Ok(())
    }

    fn queue(&mut self, text: String) -> Result<(), String> {
        self.record(format!("queue:{text}"));
        Ok(())
    }

    fn respond(&mut self, id: String, answer: String) -> Result<(), String> {
        self.record(format!("respond:{id}:{answer}"));
        Ok(())
    }

    fn cancel(&mut self) -> Result<(), String> {
        self.record("cancel".to_owned());
        Ok(())
    }

    fn new_session(&mut self) -> Result<(), String> {
        self.record("new_session".to_owned());
        Ok(())
    }

    fn set_reasoning(&mut self, effort: String) -> Result<(), String> {
        self.record(format!("set_reasoning:{effort}"));
        Ok(())
    }

    fn set_module(&mut self, id: String, enabled: bool) -> Result<Option<Value>, String> {
        self.record(format!("set_module:{id}:{enabled}"));
        Ok(Some(json!({"ok": true})))
    }
}

struct FailingBackend;

impl StdioBackend for FailingBackend {
    fn run(&mut self, _prompt: String) -> Result<(), String> {
        Err("boom".to_owned())
    }
}

fn lines(raw: &str) -> Vec<String> {
    raw.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect()
}

async fn read_line<R: AsyncBufReadExt + Unpin>(reader: &mut R) -> String {
    let mut line = String::new();
    tokio::time::timeout(Duration::from_secs(2), reader.read_line(&mut line))
        .await
        .expect("stdio line timed out")
        .expect("read stdio line");
    line.trim_end().to_owned()
}

#[tokio::test]
async fn replays_the_node_transcript_fixture() {
    let inbound = lines(include_str!("fixtures/node-stdio-inbound.jsonl"));
    let expected = lines(include_str!("fixtures/node-stdio-outbound.jsonl"));
    let mut input = inbound.join("\n");
    input.push('\n');

    let backend = RecordingBackend::default();
    let calls = Arc::clone(&backend.calls);
    let mut output = Vec::new();
    run_stdio(input.as_bytes(), &mut output, backend)
        .await
        .expect("stdio host");

    let actual: Vec<String> = String::from_utf8(output)
        .expect("utf-8 output")
        .lines()
        .map(|line| line.trim_end().to_owned())
        .filter(|line| !line.is_empty())
        .collect();
    assert_eq!(actual, expected);
    // The fixture exercises every backend hook, not just the wire shape.
    assert_eq!(
        *calls.lock().expect("calls"),
        vec![
            "run:hello".to_owned(),
            "queue:next".to_owned(),
            "respond:hitl-1:yes".to_owned(),
            "cancel".to_owned(),
            "new_session".to_owned(),
            "set_reasoning:high".to_owned(),
            "set_module:workflow:true".to_owned(),
        ]
    );
}

#[tokio::test]
async fn fragmented_lines_are_reassembled() {
    let line = "{\"type\":\"run\",\"prompt\":\"你好世界\"}\n";
    let chunks: Vec<Vec<u8>> = line.as_bytes().chunks(3).map(<[u8]>::to_vec).collect();
    let reader = ChunkReader::new(chunks);

    let mut output = Vec::new();
    run_stdio(reader, &mut output, NoopBackend)
        .await
        .expect("stdio host");

    let text = String::from_utf8(output).expect("utf-8");
    let outbound: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        outbound,
        vec!["{\"type\":\"ready\"}", "{\"type\":\"ok\",\"op\":\"run\"}"]
    );
}

#[tokio::test]
async fn crlf_blank_and_unterminated_lines_are_handled() {
    let input = "\r\n   \r\n{\"type\":\"ping\"}\r\n{\"type\":\"cancel\"}";
    let mut output = Vec::new();
    run_stdio(input.as_bytes(), &mut output, NoopBackend)
        .await
        .expect("stdio host");

    let text = String::from_utf8(output).expect("utf-8");
    let outbound: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        outbound,
        vec![
            "{\"type\":\"ready\"}",
            "{\"type\":\"pong\"}",
            "{\"type\":\"ok\",\"op\":\"cancel\"}",
        ]
    );
}

#[tokio::test]
async fn malformed_frames_keep_the_stream_alive() {
    let input = concat!(
        "not json\n",
        "42\n",
        "{\"type\":\"mystery\"}\n",
        "{\"type\":\"ping\"}\n",
    );
    let mut output = Vec::new();
    run_stdio(input.as_bytes(), &mut output, NoopBackend)
        .await
        .expect("stdio host");

    let text = String::from_utf8(output).expect("utf-8");
    let outbound: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        outbound,
        vec![
            "{\"type\":\"ready\"}",
            "{\"type\":\"error\",\"message\":\"invalid json\"}",
            "{\"type\":\"error\",\"message\":\"unknown type\"}",
            "{\"type\":\"error\",\"message\":\"unknown type\",\"op\":\"mystery\"}",
            "{\"type\":\"pong\"}",
        ]
    );
}

#[tokio::test]
async fn a_missing_required_field_is_an_invalid_frame() {
    let input = "{\"type\":\"respond\",\"id\":\"only-id\"}\n";
    let mut output = Vec::new();
    run_stdio(input.as_bytes(), &mut output, NoopBackend)
        .await
        .expect("stdio host");

    let text = String::from_utf8(output).expect("utf-8");
    let outbound: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        outbound,
        vec![
            "{\"type\":\"ready\"}",
            "{\"type\":\"error\",\"message\":\"invalid frame\",\"op\":\"respond\"}",
        ]
    );
}

#[tokio::test]
async fn backend_errors_become_error_lines_and_the_host_continues() {
    let input = "{\"type\":\"run\",\"prompt\":\"hi\"}\n{\"type\":\"ping\"}\n";
    let mut output = Vec::new();
    run_stdio(input.as_bytes(), &mut output, FailingBackend)
        .await
        .expect("stdio host");

    let text = String::from_utf8(output).expect("utf-8");
    let outbound: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    assert_eq!(
        outbound,
        vec![
            "{\"type\":\"ready\"}",
            "{\"type\":\"error\",\"message\":\"boom\"}",
            "{\"type\":\"pong\"}",
        ]
    );
}

#[tokio::test]
async fn pings_answer_and_shutdown_ends_the_loop() {
    let (client, host) = tokio::io::duplex(4096);
    let (host_read, host_write) = tokio::io::split(host);
    let (mut client_read, mut client_write) = tokio::io::split(client);
    let (events_tx, events_rx) = mpsc::unbounded_channel();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let task = tokio::spawn(run_stdio_with(
        host_read,
        host_write,
        NoopBackend,
        events_rx,
        shutdown_rx,
    ));

    let mut reader = BufReader::new(&mut client_read);
    assert_eq!(read_line(&mut reader).await, "{\"type\":\"ready\"}");

    client_write
        .write_all(b"{\"type\":\"ping\"}\n")
        .await
        .expect("write ping");
    assert_eq!(read_line(&mut reader).await, "{\"type\":\"pong\"}");

    shutdown::request(&shutdown_tx);
    let result = tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .expect("host must stop")
        .expect("join");
    assert!(result.is_ok());
    drop(events_tx);
}

#[tokio::test]
async fn backend_events_are_forwarded_as_event_frames() {
    let (client, host) = tokio::io::duplex(4096);
    let (host_read, host_write) = tokio::io::split(host);
    let (mut client_read, _client_write) = tokio::io::split(client);
    let (events_tx, events_rx) = mpsc::unbounded_channel();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let task = tokio::spawn(run_stdio_with(
        host_read,
        host_write,
        NoopBackend,
        events_rx,
        shutdown_rx,
    ));

    let mut reader = BufReader::new(&mut client_read);
    assert_eq!(read_line(&mut reader).await, "{\"type\":\"ready\"}");
    events_tx
        .send(json!({"type": "state", "state": "run"}))
        .expect("event");
    assert_eq!(
        read_line(&mut reader).await,
        "{\"type\":\"event\",\"event\":{\"type\":\"state\",\"state\":\"run\"}}"
    );

    shutdown::request(&shutdown_tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .expect("host must stop")
        .expect("join")
        .expect("io");
}

#[tokio::test]
async fn shutdown_stops_even_while_stdin_is_silent() {
    let (_events_tx, events_rx) = mpsc::unbounded_channel();
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let task = tokio::spawn(run_stdio_with(
        PendingReader,
        Vec::new(),
        NoopBackend,
        events_rx,
        shutdown_rx,
    ));

    tokio::time::sleep(Duration::from_millis(50)).await;
    shutdown::request(&shutdown_tx);
    tokio::time::timeout(Duration::from_secs(2), task)
        .await
        .expect("host must stop without stdin")
        .expect("join")
        .expect("io");
}
