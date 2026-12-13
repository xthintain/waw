//! Minimal HTTP/1.1 client over `std::net`.
//!
//! The harness is dependency-free on purpose (TASKS.md rule 1: only T001 may
//! rewrite `rust/Cargo.lock`), so this module implements exactly what the
//! conformance cases need: plain `http://` origins, request headers, an
//! optional JSON body, and five response framing modes — `Content-Length`,
//! chunked, read-until-EOF, no body for HEAD/204/304, and a line reader for
//! SSE. HTTPS is rejected explicitly; Batch 1 self-tests use loopback HTTP and
//! real parity runs are expected to target a local Node/Rust service.
//!
//! Log/report hygiene: callers must redact query parameters and authorization
//! headers before recording a request (see `harness::record_request`).

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use crate::error::Error;

pub type Headers = Vec<(String, String)>;

/// Largest non-streaming response body accepted. A conformance case that needs
/// more should read a stream instead.
pub const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

/// Parsed origin: scheme, authority, and optional path prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseUrl {
    raw: String,
    host: String,
    port: u16,
    prefix: String,
}

impl BaseUrl {
    pub fn parse(raw: &str) -> Result<Self, Error> {
        let trimmed = raw.trim().trim_end_matches('/');
        let (scheme, rest) = trimmed
            .split_once("://")
            .ok_or_else(|| Error::config(format!("base URL is missing a scheme: {raw}")))?;
        let scheme = scheme.to_ascii_lowercase();
        if scheme == "https" || scheme == "wss" {
            return Err(Error::unsupported(format!(
                "{scheme} is not supported by the dependency-free harness yet; \
                 use a loopback http:// origin"
            )));
        }
        if scheme != "http" && scheme != "ws" {
            return Err(Error::config(format!("unsupported scheme: {scheme}")));
        }
        let (authority, prefix) = match rest.split_once('/') {
            Some((authority, path)) => (authority, format!("/{}", path.trim_end_matches('/'))),
            None => (rest, String::new()),
        };
        if authority.is_empty() {
            return Err(Error::config(format!("base URL has no host: {raw}")));
        }
        let (host, port) = split_authority(authority)?;
        Ok(Self {
            raw: trimmed.to_owned(),
            host,
            port,
            prefix,
        })
    }

    pub fn raw(&self) -> &str {
        &self.raw
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// `host:port`, with IPv6 brackets preserved for the `Host` header.
    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    fn socket_addr(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    /// Join a fixture path to the origin prefix, preserving query strings.
    pub fn join_path(&self, path: &str) -> String {
        let path = if path.is_empty() {
            "/".to_owned()
        } else if path.starts_with('/') {
            path.to_owned()
        } else {
            format!("/{path}")
        };
        format!("{}{}", self.prefix, path)
    }
}

fn split_authority(authority: &str) -> Result<(String, u16), Error> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, tail) = rest
            .split_once(']')
            .ok_or_else(|| Error::config(format!("bad IPv6 authority: {authority}")))?;
        let port = match tail.strip_prefix(':') {
            Some(port) => port
                .parse::<u16>()
                .map_err(|_| Error::config(format!("bad port in {authority}")))?,
            None => 80,
        };
        return Ok((host.to_owned(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && port.chars().all(|ch| ch.is_ascii_digit()) => {
            Ok((
                host.to_owned(),
                port.parse::<u16>()
                    .map_err(|_| Error::config(format!("bad port in {authority}")))?,
            ))
        }
        _ => Ok((authority.to_owned(), 80)),
    }
}

/// One outbound request. `path` is joined onto the `BaseUrl` prefix.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: Headers,
    pub body: Option<Vec<u8>>,
}

impl HttpRequest {
    pub fn new(method: impl Into<String>, path: impl Into<String>) -> Self {
        Self {
            method: method.into(),
            path: path.into(),
            headers: Vec::new(),
            body: None,
        }
    }

    pub fn with_json_body(mut self, body: &str) -> Self {
        self.body = Some(body.as_bytes().to_vec());
        self
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        header_lookup(&self.headers, name)
    }
}

/// Fully read response for non-streaming cases.
#[derive(Debug, Clone)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Headers,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        header_lookup(&self.headers, name)
    }

    pub fn text(&self) -> Result<&str, Error> {
        std::str::from_utf8(&self.body)
            .map_err(|error| Error::protocol(format!("response body is not UTF-8: {error}")))
    }
}

pub fn header_lookup<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .rev()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

#[derive(Debug, Clone)]
pub struct HttpClient {
    base: BaseUrl,
    timeout: Duration,
}

impl HttpClient {
    pub fn new(base: BaseUrl, timeout: Duration) -> Self {
        Self { base, timeout }
    }

    pub fn base(&self) -> &BaseUrl {
        &self.base
    }

    /// Connect, send, read the head, and return a streaming body handle.
    pub fn open_stream(&self, request: &HttpRequest) -> Result<HttpStream, Error> {
        let mut stream = self.connect()?;
        write_request(&mut stream, &self.base, request)?;
        let mut reader = BufReader::new(stream);
        let (status, headers) = read_head(&mut reader)?;

        let has_body = request.method != "HEAD" && status != 204 && status != 304 && status >= 200;
        let mode = if !has_body {
            BodyMode::UntilEof
        } else if let Some(encoding) = header_lookup(&headers, "transfer-encoding") {
            if encoding.to_ascii_lowercase().contains("chunked") {
                BodyMode::Chunked {
                    remaining: 0,
                    done: false,
                }
            } else {
                BodyMode::UntilEof
            }
        } else if let Some(length) = header_lookup(&headers, "content-length") {
            let length = length
                .trim()
                .parse::<u64>()
                .map_err(|_| Error::protocol(format!("invalid Content-Length header: {length}")))?;
            BodyMode::Length { remaining: length }
        } else {
            BodyMode::UntilEof
        };

        Ok(HttpStream {
            status,
            headers,
            reader: BufReader::new(BodyReader {
                inner: reader,
                mode,
                truncated: !has_body,
            }),
        })
    }

    /// Send and fully read a response body (bounded by [`MAX_BODY_BYTES`]).
    pub fn execute(&self, request: &HttpRequest) -> Result<HttpResponse, Error> {
        let mut stream = self.open_stream(request)?;
        let body = stream.read_to_end_bounded(MAX_BODY_BYTES)?;
        Ok(HttpResponse {
            status: stream.status,
            headers: stream.headers,
            body,
        })
    }

    fn connect(&self) -> Result<TcpStream, Error> {
        connect_tcp(&self.base, self.timeout)
    }
}

/// Open a TCP connection to a parsed HTTP origin. Shared with the WebSocket
/// client so both transports honour the same resolution and timeout rules.
pub(crate) fn connect_tcp(base: &BaseUrl, timeout: Duration) -> Result<TcpStream, Error> {
    let target = base.socket_addr();
    let mut last_error = None;
    let addrs = target
        .to_socket_addrs()
        .map_err(|error| Error::io(format!("resolve {target}: {error}")))?;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(stream) => {
                stream.set_read_timeout(Some(timeout))?;
                stream.set_write_timeout(Some(timeout))?;
                stream.set_nodelay(true).ok();
                return Ok(stream);
            }
            Err(error) => last_error = Some(error),
        }
    }
    let detail = last_error
        .map(|error| error.to_string())
        .unwrap_or_else(|| "no resolved addresses".to_owned());
    Err(Error::io(format!("connect to {target}: {detail}")))
}

fn write_request(
    stream: &mut TcpStream,
    base: &BaseUrl,
    request: &HttpRequest,
) -> Result<(), Error> {
    let path = base.join_path(&request.path);
    let mut head = format!("{} {} HTTP/1.1\r\n", request.method, path);
    let mut headers = request.headers.clone();
    if header_lookup(&headers, "host").is_none() {
        headers.push(("Host".to_owned(), base.authority()));
    }
    if header_lookup(&headers, "accept").is_none() {
        headers.push(("Accept".to_owned(), "application/json".to_owned()));
    }
    if header_lookup(&headers, "connection").is_none() {
        headers.push(("Connection".to_owned(), "close".to_owned()));
    }
    if header_lookup(&headers, "user-agent").is_none() {
        headers.push((
            "User-Agent".to_owned(),
            concat!("waw-conformance/", env!("CARGO_PKG_VERSION")).to_owned(),
        ));
    }
    if let Some(body) = &request.body {
        if header_lookup(&headers, "content-type").is_none() {
            headers.push(("Content-Type".to_owned(), "application/json".to_owned()));
        }
        headers.push(("Content-Length".to_owned(), body.len().to_string()));
    }
    for (name, value) in &headers {
        if value.contains(['\r', '\n']) || name.contains(['\r', '\n']) {
            return Err(Error::config("request header contains CR/LF"));
        }
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if let Some(body) = &request.body {
        stream.write_all(body)?;
    }
    stream.flush()?;
    Ok(())
}

fn read_head(reader: &mut BufReader<TcpStream>) -> Result<(u16, Headers), Error> {
    let mut line = String::new();
    let read = reader.read_line(&mut line)?;
    if read == 0 {
        return Err(Error::protocol("connection closed before a response head"));
    }
    let status_line = line.trim_end_matches(['\r', '\n']);
    let mut parts = status_line.splitn(3, ' ');
    let version = parts.next().unwrap_or_default();
    let status = parts
        .next()
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| Error::protocol(format!("malformed status line: {status_line:?}")))?;
    if !version.starts_with("HTTP/") {
        return Err(Error::protocol(format!(
            "not an HTTP response: {status_line:?}"
        )));
    }

    let mut headers = Vec::new();
    loop {
        line.clear();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            return Err(Error::protocol("connection closed inside response headers"));
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        let (name, value) = trimmed
            .split_once(':')
            .ok_or_else(|| Error::protocol(format!("malformed header line: {trimmed:?}")))?;
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    Ok((status, headers))
}

enum BodyMode {
    UntilEof,
    Length { remaining: u64 },
    Chunked { remaining: u64, done: bool },
}

struct BodyReader<R: BufRead> {
    inner: R,
    mode: BodyMode,
    truncated: bool,
}

fn read_chunk_header<R: BufRead>(inner: &mut R) -> std::io::Result<u64> {
    let mut line = String::new();
    let read = inner.read_line(&mut line)?;
    if read == 0 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "connection closed before a chunk size",
        ));
    }
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let size_text = trimmed.split(';').next().unwrap_or_default().trim();
    u64::from_str_radix(size_text, 16).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("invalid chunk size: {trimmed:?}"),
        )
    })
}

fn consume_trailers<R: BufRead>(inner: &mut R) -> std::io::Result<()> {
    loop {
        let mut line = String::new();
        let read = inner.read_line(&mut line)?;
        if read == 0 {
            return Ok(());
        }
        if line.trim_end_matches(['\r', '\n']).is_empty() {
            return Ok(());
        }
    }
}

impl<R: BufRead> Read for BodyReader<R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        match &mut self.mode {
            BodyMode::UntilEof => {
                if self.truncated {
                    return Ok(0);
                }
                self.inner.read(buf)
            }
            BodyMode::Length { remaining } => {
                if *remaining == 0 {
                    return Ok(0);
                }
                let limit = (*remaining).min(buf.len() as u64) as usize;
                let read = self.inner.read(&mut buf[..limit])?;
                if read == 0 {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "connection closed before Content-Length bytes",
                    ));
                }
                *remaining -= read as u64;
                Ok(read)
            }
            BodyMode::Chunked { remaining, done } => {
                if *done {
                    return Ok(0);
                }
                if *remaining == 0 {
                    let size = read_chunk_header(&mut self.inner)?;
                    if size == 0 {
                        consume_trailers(&mut self.inner)?;
                        *done = true;
                        return Ok(0);
                    }
                    *remaining = size;
                }
                let limit = (*remaining).min(buf.len() as u64) as usize;
                let read = self.inner.read(&mut buf[..limit])?;
                if read == 0 {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::UnexpectedEof,
                        "connection closed inside a chunk",
                    ));
                }
                *remaining -= read as u64;
                if *remaining == 0 {
                    let mut crlf = [0u8; 2];
                    self.inner.read_exact(&mut crlf)?;
                    if &crlf != b"\r\n" {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidData,
                            "chunk is not followed by CRLF",
                        ));
                    }
                }
                Ok(read)
            }
        }
    }
}

/// Streaming response: head plus a line-oriented body reader.
pub struct HttpStream {
    pub status: u16,
    pub headers: Headers,
    reader: BufReader<BodyReader<BufReader<TcpStream>>>,
}

impl HttpStream {
    pub fn header(&self, name: &str) -> Option<&str> {
        header_lookup(&self.headers, name)
    }

    /// Read one line (including its trailing `\n`). Returns 0 at EOF.
    pub fn read_line(&mut self, line: &mut String) -> Result<usize, Error> {
        let read = self.reader.read_line(line)?;
        Ok(read)
    }

    /// Read to EOF or `limit` bytes, whichever comes first. Errs above `limit`.
    pub fn read_to_end_bounded(&mut self, limit: usize) -> Result<Vec<u8>, Error> {
        let mut body = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            let read = self.reader.read(&mut chunk)?;
            if read == 0 {
                break;
            }
            if body.len() + read > limit {
                return Err(Error::protocol(format!(
                    "response body exceeds {limit} bytes"
                )));
            }
            body.extend_from_slice(&chunk[..read]);
        }
        Ok(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufReader, Read};
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn parses_origins_and_rejects_tls() {
        let base = BaseUrl::parse("http://127.0.0.1:18001/base/").unwrap();
        assert_eq!(base.host(), "127.0.0.1");
        assert_eq!(base.port(), 18001);
        assert_eq!(base.join_path("/health"), "/base/health");
        assert_eq!(base.join_path("x"), "/base/x");
        assert!(BaseUrl::parse("https://example.com").is_err());
        assert!(BaseUrl::parse("127.0.0.1:80").is_err());
        let ipv6 = BaseUrl::parse("http://[::1]:9").unwrap();
        assert_eq!(ipv6.authority(), "[::1]:9");
    }

    #[test]
    fn header_lookup_is_case_insensitive_and_last_wins() {
        let headers = vec![
            ("Content-Type".to_owned(), "a".to_owned()),
            ("content-type".to_owned(), "b".to_owned()),
        ];
        assert_eq!(header_lookup(&headers, "CONTENT-TYPE"), Some("b"));
    }

    #[test]
    fn chunked_body_reader_handles_sizes_and_trailers() {
        let wire = b"4\r\nWiki\r\n5\r\npedia\r\n0\r\nX-Trailer: 1\r\n\r\n";
        let mut reader = BodyReader {
            inner: BufReader::new(&wire[..]),
            mode: BodyMode::Chunked {
                remaining: 0,
                done: false,
            },
            truncated: false,
        };
        let mut body = Vec::new();
        reader.read_to_end(&mut body).unwrap();
        assert_eq!(body, b"Wikipedia");
    }

    #[test]
    fn content_length_reader_stops_at_length() {
        let wire = b"hello trailing";
        let mut reader = BodyReader {
            inner: BufReader::new(&wire[..]),
            mode: BodyMode::Length { remaining: 5 },
            truncated: false,
        };
        let mut body = Vec::new();
        reader.read_to_end(&mut body).unwrap();
        assert_eq!(body, b"hello");
    }

    #[test]
    fn client_reads_content_length_and_chunked_responses() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = thread::spawn(move || {
            for (index, response) in [
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 7\r\n\r\n{\"a\":1}",
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/event-stream\r\n\r\n7\r\n{\"a\":1}\r\n0\r\n\r\n",
            ]
            .into_iter()
            .enumerate()
            {
                let (mut stream, _) = listener.accept().unwrap();
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    stream.read_exact(&mut byte).unwrap();
                    head.push(byte[0]);
                }
                stream.write_all(response.as_bytes()).unwrap();
                if index == 1 {
                    break;
                }
            }
        });

        let base = BaseUrl::parse(&format!("http://{addr}")).unwrap();
        let client = HttpClient::new(base, Duration::from_secs(2));
        let response = client
            .execute(&HttpRequest::new("GET", "/one"))
            .expect("first response");
        assert_eq!(response.status, 200);
        assert_eq!(response.body, b"{\"a\":1}");
        let response = client
            .execute(&HttpRequest::new("GET", "/two"))
            .expect("second response");
        assert_eq!(response.body, b"{\"a\":1}");
        handle.join().unwrap();
    }
}
