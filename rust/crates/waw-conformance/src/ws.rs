//! Minimal RFC 6455 WebSocket client (text frames only).
//!
//! `/agent` conformance compares the ordered sequence of JSON events, so the
//! harness needs only: an HTTP upgrade handshake, masked client text frames,
//! unmasked server text frames (fragmentation supported), ping/pong, and close.
//! Binary frames fail loudly instead of being skipped — a binary event in a
//! JSON event stream is a contract regression, not something to normalize.

use std::io::{Read, Write};
use std::net::TcpStream;
use std::time::Duration;

use crate::codec::{base64_encode, fill_random, websocket_accept};
use crate::error::{Error, ErrorKind};
use crate::http::BaseUrl;
use crate::json::JsonValue;

pub const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024;
const MAX_HANDSHAKE_BYTES: usize = 16 * 1024;

const OPCODE_CONTINUATION: u8 = 0x0;
const OPCODE_TEXT: u8 = 0x1;
const OPCODE_BINARY: u8 = 0x2;
const OPCODE_CLOSE: u8 = 0x8;
const OPCODE_PING: u8 = 0x9;
const OPCODE_PONG: u8 = 0xa;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Frame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

pub struct WsConnection {
    stream: TcpStream,
}

impl WsConnection {
    pub fn connect(
        base: &BaseUrl,
        path: &str,
        headers: &[(String, String)],
        timeout: Duration,
    ) -> Result<Self, Error> {
        let mut stream = crate::http::connect_tcp(base, timeout)?;
        let mut key_bytes = [0u8; 16];
        fill_random(&mut key_bytes);
        let key = base64_encode(&key_bytes);
        let joined = base.join_path(path);

        let mut request = format!("GET {joined} HTTP/1.1\r\n");
        let mut has_host = false;
        let mut has_upgrade = false;
        let mut has_connection = false;
        for (name, value) in headers {
            let lower = name.to_ascii_lowercase();
            has_host |= lower == "host";
            has_upgrade |= lower == "upgrade";
            has_connection |= lower == "connection";
            if value.contains(['\r', '\n']) || name.contains(['\r', '\n']) {
                return Err(Error::config("websocket header contains CR/LF"));
            }
            request.push_str(&format!("{name}: {value}\r\n"));
        }
        if !has_host {
            request.push_str(&format!("Host: {}\r\n", base.authority()));
        }
        if !has_upgrade {
            request.push_str("Upgrade: websocket\r\n");
        }
        if !has_connection {
            request.push_str("Connection: Upgrade\r\n");
        }
        request.push_str(&format!("Sec-WebSocket-Key: {key}\r\n"));
        request.push_str("Sec-WebSocket-Version: 13\r\n\r\n");
        stream.write_all(request.as_bytes())?;
        stream.flush()?;

        let head = read_handshake_head(&mut stream)?;
        let (status, response_headers) = parse_handshake_head(&head)?;
        if status != 101 {
            return Err(Error::protocol(format!(
                "websocket upgrade rejected with HTTP {status}"
            )));
        }
        let accept = crate::http::header_lookup(&response_headers, "sec-websocket-accept")
            .ok_or_else(|| Error::protocol("upgrade response is missing Sec-WebSocket-Accept"))?;
        let expected = websocket_accept(&key);
        if accept.trim() != expected {
            return Err(Error::protocol(format!(
                "Sec-WebSocket-Accept mismatch (expected {expected})"
            )));
        }

        Ok(Self { stream })
    }

    pub fn send_text(&mut self, text: &str) -> Result<(), Error> {
        let bytes = encode_client_frame(OPCODE_TEXT, text.as_bytes());
        self.stream.write_all(&bytes)?;
        self.stream.flush()?;
        Ok(())
    }

    pub fn send_json(&mut self, value: &JsonValue) -> Result<(), Error> {
        self.send_text(&value.to_compact())
    }

    /// Read JSON text messages until `limit` (when non-zero), a JSON `type`
    /// equal to `stop_event`, a close frame, or the deadline.
    pub fn collect(
        &mut self,
        limit: usize,
        stop_event: Option<&str>,
    ) -> Result<WsCollection, Error> {
        let mut messages = Vec::new();
        let mut fragment: Option<Vec<u8>> = None;
        let mut closed = false;
        let mut timed_out = false;

        loop {
            let frame = match read_frame(&mut self.stream) {
                Ok(frame) => frame,
                Err(error) if error.kind == ErrorKind::Timeout => {
                    timed_out = true;
                    break;
                }
                Err(error) => return Err(error),
            };
            match frame.opcode {
                OPCODE_TEXT | OPCODE_CONTINUATION => {
                    if frame.opcode == OPCODE_CONTINUATION && fragment.is_none() {
                        return Err(Error::protocol("continuation frame without a message"));
                    }
                    if frame.opcode == OPCODE_TEXT && fragment.is_some() {
                        return Err(Error::protocol(
                            "new text frame before the fragmented message finished",
                        ));
                    }
                    let buffer = fragment.get_or_insert_with(Vec::new);
                    buffer.extend_from_slice(&frame.payload);
                    if frame.fin {
                        let bytes = fragment.take().unwrap_or_default();
                        let text = String::from_utf8(bytes)?;
                        let value = JsonValue::parse(&text).map_err(|error| {
                            Error::protocol(format!("websocket text frame is not JSON: {error}"))
                        })?;
                        let stop = stop_event.is_some_and(|name| {
                            value.object_get("type").and_then(JsonValue::as_str) == Some(name)
                        });
                        messages.push(value);
                        if stop || (limit != 0 && messages.len() >= limit) {
                            break;
                        }
                    }
                }
                OPCODE_BINARY => {
                    return Err(Error::unsupported(
                        "binary websocket frames are not part of the JSON event contract",
                    ));
                }
                OPCODE_PING => {
                    let pong = encode_client_frame(OPCODE_PONG, &frame.payload);
                    self.stream.write_all(&pong)?;
                    self.stream.flush()?;
                }
                OPCODE_PONG => {}
                OPCODE_CLOSE => {
                    let echo = encode_client_frame(OPCODE_CLOSE, &[]);
                    let _ = self.stream.write_all(&echo);
                    let _ = self.stream.flush();
                    closed = true;
                    break;
                }
                other => {
                    return Err(Error::protocol(format!(
                        "unsupported websocket opcode: {other}"
                    )));
                }
            }
        }

        Ok(WsCollection {
            messages,
            closed,
            timed_out,
        })
    }
}

#[derive(Debug, Clone)]
pub struct WsCollection {
    pub messages: Vec<JsonValue>,
    pub closed: bool,
    pub timed_out: bool,
}

fn read_handshake_head(stream: &mut TcpStream) -> Result<String, Error> {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        let read = stream.read(&mut byte)?;
        if read == 0 {
            return Err(Error::protocol(
                "connection closed before the websocket handshake completed",
            ));
        }
        head.push(byte[0]);
        if head.len() > MAX_HANDSHAKE_BYTES {
            return Err(Error::protocol("websocket handshake head is too large"));
        }
    }
    String::from_utf8(head).map_err(|error| Error::protocol(error.to_string()))
}

fn parse_handshake_head(head: &str) -> Result<(u16, Vec<(String, String)>), Error> {
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or_default();
    let mut parts = status_line.splitn(3, ' ');
    let version = parts.next().unwrap_or_default();
    let status = parts
        .next()
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| Error::protocol(format!("malformed handshake status: {status_line:?}")))?;
    if !version.starts_with("HTTP/") {
        return Err(Error::protocol(format!(
            "not an HTTP handshake: {status_line:?}"
        )));
    }
    let mut headers = Vec::new();
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
    }
    Ok((status, headers))
}

/// Encode a masked client frame. RFC 6455 §5.3 requires client masking.
pub fn encode_client_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut mask = [0u8; 4];
    fill_random(&mut mask);
    encode_frame(opcode, payload, true, mask)
}

fn encode_frame(opcode: u8, payload: &[u8], masked: bool, mask: [u8; 4]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 14);
    out.push(0x80 | opcode);
    let mask_bit = if masked { 0x80 } else { 0 };
    match payload.len() {
        length @ 0..=125 => out.push(mask_bit | length as u8),
        length @ 126..=65535 => {
            out.push(mask_bit | 126);
            out.extend_from_slice(&(length as u16).to_be_bytes());
        }
        length => {
            out.push(mask_bit | 127);
            out.extend_from_slice(&(length as u64).to_be_bytes());
        }
    }
    if masked {
        out.extend_from_slice(&mask);
        for (index, byte) in payload.iter().enumerate() {
            out.push(byte ^ mask[index % 4]);
        }
    } else {
        out.extend_from_slice(payload);
    }
    out
}

/// Read one frame. Used by the client and by the in-crate self-test server.
pub(crate) fn read_frame<R: Read>(reader: &mut R) -> Result<Frame, Error> {
    let mut header = [0u8; 2];
    read_exact_timeout(reader, &mut header)?;
    let fin = header[0] & 0x80 != 0;
    let rsv = header[0] & 0x70;
    let opcode = header[0] & 0x0f;
    let masked = header[1] & 0x80 != 0;
    if rsv != 0 {
        return Err(Error::protocol("websocket RSV bits are not supported"));
    }
    let mut length = (header[1] & 0x7f) as u64;
    if length == 126 {
        let mut extended = [0u8; 2];
        read_exact_timeout(reader, &mut extended)?;
        length = u16::from_be_bytes(extended) as u64;
    } else if length == 127 {
        let mut extended = [0u8; 8];
        read_exact_timeout(reader, &mut extended)?;
        length = u64::from_be_bytes(extended);
    }
    if length > MAX_FRAME_BYTES as u64 {
        return Err(Error::protocol(format!(
            "websocket frame exceeds {MAX_FRAME_BYTES} bytes"
        )));
    }
    if opcode >= 0x8 && (!fin || length > 125) {
        return Err(Error::protocol("invalid websocket control frame"));
    }
    let mut mask = [0u8; 4];
    if masked {
        read_exact_timeout(reader, &mut mask)?;
    }
    let mut payload = vec![0u8; length as usize];
    read_exact_timeout(reader, &mut payload)?;
    if masked {
        for (index, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[index % 4];
        }
    }
    Ok(Frame {
        fin,
        opcode,
        payload,
    })
}

fn read_exact_timeout<R: Read>(reader: &mut R, buffer: &mut [u8]) -> Result<(), Error> {
    reader.read_exact(buffer)?;
    Ok(())
}

/// Server-side frame encoder used by the self-test stub (unmasked).
pub(crate) fn encode_server_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    encode_frame(opcode, payload, false, [0; 4])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn masked_client_frame_round_trips() {
        let payload = b"{\"type\":\"run\"}";
        let bytes = encode_frame(OPCODE_TEXT, payload, true, [1, 2, 3, 4]);
        let frame = read_frame(&mut Cursor::new(bytes)).unwrap();
        assert!(frame.fin);
        assert_eq!(frame.opcode, OPCODE_TEXT);
        assert_eq!(frame.payload, payload);
    }

    #[test]
    fn extended_length_and_fragments_round_trip() {
        let payload = vec![7u8; 70_000];
        let bytes = encode_frame(OPCODE_BINARY, &payload, false, [0; 4]);
        let frame = read_frame(&mut Cursor::new(bytes)).unwrap();
        assert_eq!(frame.payload.len(), 70_000);
        assert_eq!(frame.payload, payload);
    }

    #[test]
    fn rejects_rsv_and_bad_control_frames() {
        assert!(read_frame(&mut Cursor::new(vec![0xF1, 0x00])).is_err());
        assert!(read_frame(&mut Cursor::new(vec![0x09, 0xFE])).is_err());
    }

    #[test]
    fn server_frames_are_unmasked_and_parse() {
        let bytes = encode_server_frame(OPCODE_TEXT, b"hello");
        assert_eq!(bytes[1] & 0x80, 0);
        let frame = read_frame(&mut Cursor::new(bytes)).unwrap();
        assert_eq!(frame.payload, b"hello");
    }
}
