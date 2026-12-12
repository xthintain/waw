//! Framed JSON-RPC shared with the TUI host.
//!
//! Mirrors `native/bdy-core` (and `tui/src/host/bdy/bdy-rpc.ts`): a 4-byte
//! big-endian body length followed by one UTF-8 JSON object. Keeping the same
//! framing means the host can reuse its framing knowledge and, more importantly,
//! a bug report about one native child transfers to the other.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, Read, Write};

pub const MAX_FRAME: usize = 16 << 20;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub id: String,
    pub method: String,
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct Response {
    pub id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Response {
    pub fn ok(id: impl Into<String>, result: Value) -> Self {
        Self {
            id: id.into(),
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn error(id: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            ok: false,
            result: None,
            error: Some(message.into()),
        }
    }
}

/// Reads one frame. `Ok(None)` is a clean EOF between frames.
pub fn read_frame<R: Read>(reader: &mut R) -> io::Result<Option<Request>> {
    let mut header = [0u8; 4];
    let mut read = 0usize;
    while read < 4 {
        match reader.read(&mut header[read..])? {
            0 if read == 0 => return Ok(None),
            0 => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "eof inside frame header",
                ))
            }
            n => read += n,
        }
    }
    let size = u32::from_be_bytes(header) as usize;
    if size == 0 || size > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("invalid frame size {size}"),
        ));
    }
    let mut body = vec![0u8; size];
    reader.read_exact(&mut body)?;
    let request = serde_json::from_slice(&body)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("invalid json: {e}")))?;
    Ok(Some(request))
}

pub fn write_frame<W: Write>(writer: &mut W, response: &Response) -> io::Result<()> {
    let body = serde_json::to_vec(response)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    if body.len() > MAX_FRAME {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "response frame too large",
        ));
    }
    writer.write_all(&(body.len() as u32).to_be_bytes())?;
    writer.write_all(&body)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn round_trips_one_frame() {
        let body = br#"{"id":"1","method":"ping","token":"t","params":null}"#;
        let mut bytes = (body.len() as u32).to_be_bytes().to_vec();
        bytes.extend_from_slice(body);
        let request = read_frame(&mut Cursor::new(bytes)).unwrap().unwrap();
        assert_eq!(request.id, "1");
        assert_eq!(request.method, "ping");
        assert_eq!(request.token, "t");
    }

    #[test]
    fn writes_a_framed_response() {
        let mut out = Vec::new();
        write_frame(
            &mut out,
            &Response::ok("1", serde_json::json!({"pong": true})),
        )
        .unwrap();
        let size = u32::from_be_bytes(out[..4].try_into().unwrap()) as usize;
        assert_eq!(size, out.len() - 4);
        let body: Value = serde_json::from_slice(&out[4..]).unwrap();
        assert_eq!(body["ok"], true);
        assert_eq!(body["result"]["pong"], true);
    }

    #[test]
    fn rejects_an_oversized_frame() {
        let mut bytes = (MAX_FRAME as u32 + 1).to_be_bytes().to_vec();
        bytes.push(0);
        assert!(read_frame(&mut Cursor::new(bytes)).is_err());
    }
}
