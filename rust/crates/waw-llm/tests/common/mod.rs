//! Loopback fake HTTP/SSE server for provider integration tests.
//!
//! The server speaks just enough HTTP/1.1 for reqwest to receive a scripted
//! response: it reads one request per connection, records it, writes response
//! headers (optionally after a delay), then writes the body in fixed-size
//! chunks (optionally with a gap between them) and closes the socket.
//!
//! Nothing here reaches a real provider: every socket binds `127.0.0.1:0`.

#![allow(dead_code)]

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

/// One request as the fake server saw it.
#[derive(Debug, Clone)]
pub struct RecordedRequest {
    pub request_line: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RecordedRequest {
    /// Request target, e.g. `/v1/chat/completions`.
    pub fn path(&self) -> &str {
        self.request_line.split_whitespace().nth(1).unwrap_or("")
    }

    /// Case-insensitive header lookup; names are stored lower-cased.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    pub fn body_json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).expect("recorded request body is JSON")
    }
}

/// Scripted response for one accepted connection.
#[derive(Debug, Clone)]
pub struct FakeResponse {
    pub status: u16,
    pub reason: &'static str,
    pub content_type: &'static str,
    pub body: Vec<u8>,
    pub extra_headers: Vec<(String, String)>,
    /// 0 writes the whole body at once.
    pub chunk_size: usize,
    pub chunk_delay: Option<Duration>,
    /// Delay between reading the request and writing headers.
    pub header_delay: Option<Duration>,
    /// Keep the socket open this long after the body instead of closing.
    pub keep_open: Option<Duration>,
}

impl FakeResponse {
    pub fn sse(body: impl Into<String>) -> Self {
        Self {
            status: 200,
            reason: "OK",
            content_type: "text/event-stream",
            body: body.into().into_bytes(),
            extra_headers: Vec::new(),
            chunk_size: 0,
            chunk_delay: None,
            header_delay: None,
            keep_open: None,
        }
    }

    pub fn error(status: u16, reason: &'static str, body: impl Into<String>) -> Self {
        Self {
            status,
            reason,
            content_type: "text/plain; charset=utf-8",
            body: body.into().into_bytes(),
            extra_headers: Vec::new(),
            chunk_size: 0,
            chunk_delay: None,
            header_delay: None,
            keep_open: None,
        }
    }

    /// Write the body in `size`-byte pieces, sleeping `delay` between them.
    pub fn chunked(mut self, size: usize, delay: Duration) -> Self {
        assert!(size > 0, "chunk size must be positive");
        self.chunk_size = size;
        self.chunk_delay = Some(delay);
        self
    }

    pub fn delayed_headers(mut self, delay: Duration) -> Self {
        self.header_delay = Some(delay);
        self
    }

    pub fn keep_open(mut self, delay: Duration) -> Self {
        self.keep_open = Some(delay);
        self
    }

    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.extra_headers.push((name.into(), value.into()));
        self
    }
}

/// A running loopback server with the requests it has seen so far.
pub struct FakeServer {
    addr: SocketAddr,
    requests: Arc<Mutex<Vec<RecordedRequest>>>,
    task: JoinHandle<()>,
}

impl FakeServer {
    /// Serve `responses` in connection order; extra connections get a 500.
    pub async fn start(responses: Vec<FakeResponse>) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("bind fake server");
        let addr = listener.local_addr().expect("fake server address");
        let requests = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&requests);
        let responses = Arc::new(responses);
        let next = Arc::new(AtomicUsize::new(0));

        let task = tokio::spawn(async move {
            loop {
                let Ok((socket, _)) = listener.accept().await else {
                    break;
                };
                let index = next.fetch_add(1, Ordering::SeqCst);
                let response = responses.get(index).cloned().unwrap_or_else(|| {
                    FakeResponse::error(500, "Internal Server Error", "unscripted request")
                });
                let recorded = Arc::clone(&recorded);
                tokio::spawn(async move {
                    serve(socket, response, recorded).await;
                });
            }
        });

        Self {
            addr,
            requests,
            task,
        }
    }

    pub fn base_url(&self) -> String {
        format!("http://{}", self.addr)
    }

    pub fn requests(&self) -> Vec<RecordedRequest> {
        self.requests.lock().expect("requests lock").clone()
    }
}

impl Drop for FakeServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(
    mut socket: TcpStream,
    response: FakeResponse,
    recorded: Arc<Mutex<Vec<RecordedRequest>>>,
) {
    let Some(request) = read_request(&mut socket).await else {
        return;
    };
    recorded.lock().expect("requests lock").push(request);

    if let Some(delay) = response.header_delay {
        tokio::time::sleep(delay).await;
    }

    let mut head = format!(
        "HTTP/1.1 {} {}\r\ncontent-type: {}\r\ncache-control: no-cache\r\nconnection: close\r\n",
        response.status, response.reason, response.content_type
    );
    for (name, value) in &response.extra_headers {
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    if socket.write_all(head.as_bytes()).await.is_err() {
        return;
    }

    if !response.body.is_empty() {
        let size = if response.chunk_size == 0 {
            response.body.len()
        } else {
            response.chunk_size
        };
        for chunk in response.body.chunks(size) {
            if socket.write_all(chunk).await.is_err() {
                return;
            }
            if let Some(delay) = response.chunk_delay {
                tokio::time::sleep(delay).await;
            }
        }
    }

    if let Some(delay) = response.keep_open {
        tokio::time::sleep(delay).await;
    }
    let _ = socket.shutdown().await;
}

async fn read_request(socket: &mut TcpStream) -> Option<RecordedRequest> {
    const MAX_HEAD: usize = 64 * 1024;
    let mut raw = Vec::new();
    let mut buffer = [0u8; 4096];

    let head_end = loop {
        let read = socket.read(&mut buffer).await.ok()?;
        if read == 0 {
            return None;
        }
        raw.extend_from_slice(&buffer[..read]);
        if let Some(found) = raw
            .windows(4)
            .position(|window| window == b"\r\n\r\n".as_slice())
        {
            break found;
        }
        if raw.len() > MAX_HEAD {
            return None;
        }
    };

    let head = String::from_utf8_lossy(&raw[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default().to_string();
    let headers: Vec<(String, String)> = lines
        .filter_map(|line| {
            let (name, value) = line.split_once(':')?;
            Some((name.trim().to_ascii_lowercase(), value.trim().to_string()))
        })
        .collect();
    let content_length = headers
        .iter()
        .find(|(name, _)| name == "content-length")
        .and_then(|(_, value)| value.parse::<usize>().ok())
        .unwrap_or(0);

    let mut body = raw[head_end + 4..].to_vec();
    while body.len() < content_length {
        let read = socket.read(&mut buffer).await.ok()?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&buffer[..read]);
    }
    body.truncate(content_length);

    Some(RecordedRequest {
        request_line,
        headers,
        body,
    })
}
