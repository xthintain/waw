//! In-process stub servers for the Batch 1 self-test.
//!
//! One stub instance models one side (baseline or candidate). Both run on
//! ephemeral loopback ports and answer the frozen health body shape, a minimal
//! auth flow, an SSE stream, and the `/agent` WebSocket sequence. Generated
//! values differ deliberately between sides so the self-test proves the finite
//! normalization allow-list is doing the work rather than the values matching
//! by accident.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crate::codec::websocket_accept;
use crate::error::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StubFlavor {
    Baseline,
    Candidate,
    /// Returns a different `service` in `/health`; used to prove the comparator
    /// fails when the candidate drifts.
    Divergent,
}

impl StubFlavor {
    fn label(self) -> &'static str {
        match self {
            Self::Baseline => "baseline",
            Self::Candidate => "candidate",
            Self::Divergent => "divergent",
        }
    }

    fn request_id_seed(self) -> u64 {
        match self {
            Self::Baseline => 0x1000_0000_0000,
            Self::Candidate => 0x2000_0000_0000,
            Self::Divergent => 0x3000_0000_0000,
        }
    }
}

pub struct StubServer {
    base_url: String,
    shutdown: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl StubServer {
    pub fn start(flavor: StubFlavor) -> Result<Self, Error> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|error| Error::io(format!("bind stub server: {error}")))?;
        let address = listener
            .local_addr()
            .map_err(|error| Error::io(format!("stub local_addr: {error}")))?;
        listener
            .set_nonblocking(true)
            .map_err(|error| Error::io(format!("stub nonblocking: {error}")))?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let thread_shutdown = Arc::clone(&shutdown);
        let counter = Arc::new(AtomicU64::new(flavor.request_id_seed()));
        let handle = thread::spawn(move || {
            while !thread_shutdown.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let counter = Arc::clone(&counter);
                        thread::spawn(move || {
                            let _ = handle_connection(stream, flavor, &counter);
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2));
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(Self {
            base_url: format!("http://{address}"),
            shutdown,
            handle: Some(handle),
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn stop(mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for StubServer {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Debug)]
struct StubRequest {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl StubRequest {
    fn header(&self, name: &str) -> Option<&str> {
        crate::http::header_lookup(&self.headers, name)
    }
}

fn handle_connection(
    mut stream: TcpStream,
    flavor: StubFlavor,
    counter: &AtomicU64,
) -> Result<(), Error> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let request = read_request(&mut stream)?;

    if request
        .header("upgrade")
        .is_some_and(|value| value.eq_ignore_ascii_case("websocket"))
    {
        return handle_websocket(stream, &request, flavor, counter);
    }
    if request.path == "/events" && request.method == "GET" {
        return handle_sse(stream, flavor, counter);
    }
    if request.path == "/health" && request.method == "GET" {
        return handle_health(stream, &request, flavor, counter);
    }
    if request.path.starts_with("/auth/") {
        return handle_auth(stream, &request, flavor, counter);
    }
    write_json(
        &mut stream,
        404,
        &crate::json_obj! {
            "statusCode" => 404u64,
            "message" => "Not Found",
        },
    )
}

fn handle_health(
    mut stream: TcpStream,
    request: &StubRequest,
    flavor: StubFlavor,
    counter: &AtomicU64,
) -> Result<(), Error> {
    let request_id = next_request_id(counter);
    let is_gateway_host = request
        .header("host")
        .is_some_and(|host| host.starts_with("gateway."));
    let service = match flavor {
        StubFlavor::Divergent => "drifted-service",
        _ if is_gateway_host => "gateway",
        _ => "auth-service",
    };
    let body = crate::json_obj! {
        "status" => "ok",
        "requestId" => request_id.clone(),
        "service" => service,
    };
    let text = body.to_compact();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n\
         X-Request-Id: {request_id}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(response.as_bytes())?;
    stream.flush()?;
    Ok(())
}

fn handle_auth(
    mut stream: TcpStream,
    request: &StubRequest,
    flavor: StubFlavor,
    counter: &AtomicU64,
) -> Result<(), Error> {
    let email = parse_json_bytes(&request.body)
        .and_then(|value| {
            value
                .object_get("email")
                .and_then(crate::json::JsonValue::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "conformance@example.com".to_owned());
    let user_id = "u-conformance-0001".to_owned();

    match (request.method.as_str(), request.path.as_str()) {
        ("POST", "/auth/local/register") => {
            let tokens = next_tokens(flavor, counter);
            write_json(&mut stream, 201, &auth_result(&user_id, &email, &tokens))
        }
        ("POST", "/auth/local/login") => {
            let tokens = next_tokens(flavor, counter);
            write_json(&mut stream, 200, &auth_result(&user_id, &email, &tokens))
        }
        ("POST", "/auth/refresh") => {
            let tokens = next_tokens(flavor, counter);
            write_json(&mut stream, 200, &auth_result(&user_id, &email, &tokens))
        }
        ("GET", "/auth/me") => {
            let authorized = request
                .header("authorization")
                .is_some_and(|value| value.starts_with("Bearer "));
            if authorized {
                write_json(
                    &mut stream,
                    200,
                    &crate::json_obj! {
                        "userId" => user_id,
                        "email" => email,
                    },
                )
            } else {
                write_json(
                    &mut stream,
                    401,
                    &crate::json_obj! {
                        "statusCode" => 401u64,
                        "message" => "missing bearer token",
                        "error" => "Unauthorized",
                    },
                )
            }
        }
        _ => write_json(
            &mut stream,
            404,
            &crate::json_obj! {
                "statusCode" => 404u64,
                "message" => "Not Found",
            },
        ),
    }
}

struct Tokens {
    access: String,
    refresh: String,
}

fn next_tokens(flavor: StubFlavor, counter: &AtomicU64) -> Tokens {
    let sequence = counter.fetch_add(1, Ordering::Relaxed);
    let label = flavor.label();
    Tokens {
        access: format!("{label}-access-{sequence}"),
        refresh: format!("{label}-refresh-{sequence}"),
    }
}

fn auth_result(user_id: &str, email: &str, tokens: &Tokens) -> crate::json::JsonValue {
    crate::json_obj! {
        "userId" => user_id.to_owned(),
        "email" => email.to_owned(),
        "accessToken" => tokens.access.clone(),
        "refreshToken" => tokens.refresh.clone(),
    }
}

fn handle_sse(
    mut stream: TcpStream,
    _flavor: StubFlavor,
    counter: &AtomicU64,
) -> Result<(), Error> {
    let request_id = next_request_id(counter);
    let events = sse_events(&request_id);
    let mut body = String::new();
    for (index, event) in events.iter().enumerate() {
        body.push_str(&format!("id: {}\nevent: {}\n", index + 1, event.name));
        for line in &event.data_lines {
            body.push_str(&format!("data: {line}\n"));
        }
        body.push('\n');
    }

    let mut response = String::from(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\
         Cache-Control: no-cache\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
    )
    .into_bytes();
    // Split the body into small chunks so the client's chunk decoder and SSE
    // line reader are exercised across chunk boundaries.
    for chunk in body.as_bytes().chunks(23) {
        response.extend_from_slice(format!("{:x}\r\n", chunk.len()).as_bytes());
        response.extend_from_slice(chunk);
        response.extend_from_slice(b"\r\n");
    }
    response.extend_from_slice(b"0\r\n\r\n");
    stream.write_all(&response)?;
    stream.flush()?;
    Ok(())
}

struct SseEvent {
    name: &'static str,
    data_lines: Vec<String>,
}

fn sse_events(request_id: &str) -> Vec<SseEvent> {
    vec![
        SseEvent {
            name: "tool_call",
            data_lines: vec![format!(
                r#"{{"type":"tool_call","tool":"session","args":{{"sessionId":"s-conformance"}},"callId":"session","requestId":"{request_id}"}}"#
            )],
        },
        SseEvent {
            name: "token",
            // Deliberately split across two `data:` lines; joining with `\n`
            // still produces valid JSON at a token boundary.
            data_lines: vec![
                r#"{"type":"token","#.to_owned(),
                format!(r#""text":"hello","requestId":"{request_id}"}}"#),
            ],
        },
        SseEvent {
            name: "done",
            data_lines: vec![format!(r#"{{"type":"done","requestId":"{request_id}"}}"#)],
        },
    ]
}

fn handle_websocket(
    mut stream: TcpStream,
    request: &StubRequest,
    _flavor: StubFlavor,
    counter: &AtomicU64,
) -> Result<(), Error> {
    let key = request
        .header("sec-websocket-key")
        .ok_or_else(|| Error::protocol("stub: handshake without Sec-WebSocket-Key"))?;
    let accept = websocket_accept(key);
    let response = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\
         Connection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    stream.write_all(response.as_bytes())?;
    stream.flush()?;

    // Wait for the client's first message so the fixture's `send` block is
    // exercised; ignore errors (a client may disconnect early).
    let _ = crate::ws::read_frame(&mut stream);

    let request_id = next_request_id(counter);
    let events = ws_events(&request_id);
    for event in events {
        let frame = crate::ws::encode_server_frame(0x1, event.as_bytes());
        stream.write_all(&frame)?;
        stream.flush()?;
    }
    let close = crate::ws::encode_server_frame(0x8, &[]);
    stream.write_all(&close)?;
    stream.flush()?;
    Ok(())
}

fn ws_events(request_id: &str) -> Vec<String> {
    vec![
        format!(
            r#"{{"type":"tool_call","tool":"session","args":{{"sessionId":"s-conformance"}},"callId":"session","requestId":"{request_id}"}}"#
        ),
        format!(r#"{{"type":"token","text":"hello","requestId":"{request_id}"}}"#),
        format!(
            r#"{{"type":"tool_result","callId":"call-1","result":{{"content":[{{"type":"text","text":"ok"}}]}},"requestId":"{request_id}"}}"#
        ),
        format!(r#"{{"type":"done","requestId":"{request_id}"}}"#),
    ]
}

fn next_request_id(counter: &AtomicU64) -> String {
    let value = counter.fetch_add(1, Ordering::Relaxed);
    format!("00000000-0000-4000-8000-{value:012x}")
}

fn write_json(
    stream: &mut TcpStream,
    status: u16,
    body: &crate::json::JsonValue,
) -> Result<(), Error> {
    let reason = match status {
        200 => "OK",
        201 => "Created",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        _ => "Stub",
    };
    let text = body.to_compact();
    let response = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\n\
         Content-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    stream.write_all(response.as_bytes())?;
    stream.flush()?;
    Ok(())
}

fn read_request(stream: &mut TcpStream) -> Result<StubRequest, Error> {
    // Read the head one byte at a time: a buffered reader would swallow the
    // first WebSocket frame that follows the upgrade request.
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let read = stream.read(&mut byte)?;
        if read == 0 {
            return Err(Error::protocol(
                "stub: connection closed inside request head",
            ));
        }
        head.push(byte[0]);
        if head.len() > 64 * 1024 {
            return Err(Error::protocol("stub: request head is too large"));
        }
    }
    let head =
        String::from_utf8(head).map_err(|_| Error::protocol("stub: request head is not UTF-8"))?;
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or_default();
    let mut parts = request_line.splitn(3, ' ');
    let method = parts.next().unwrap_or_default().to_owned();
    let path = parts.next().unwrap_or_default().to_owned();
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
    }
    let content_length = crate::http::header_lookup(&headers, "content-length")
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(0);
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        stream.read_exact(&mut body)?;
    }
    Ok(StubRequest {
        method,
        path,
        headers,
        body,
    })
}

fn parse_json_bytes(bytes: &[u8]) -> Option<crate::json::JsonValue> {
    let text = std::str::from_utf8(bytes).ok()?;
    crate::json::JsonValue::parse(text).ok()
}
