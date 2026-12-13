//! HTTP transport seam and the reqwest implementation.
//!
//! The adapters depend on the [`Transport`] trait, not on reqwest directly, so
//! a test can substitute a transport if it ever needs to. Production tests use
//! the real reqwest client against a fake loopback SSE server, which exercises
//! connection handling, chunked reads and cancellation end to end without
//! reaching a provider.
//!
//! Credentials live only in [`HttpRequest::headers`]; nothing here logs.

use std::time::Duration;

use bytes::Bytes;
use futures_core::Stream;
use futures_util::StreamExt;
use serde_json::Value;

use crate::cancel::CancellationToken;
use crate::error::LlmError;
use crate::types::BoxFuture;

/// Chunk stream of a response body.
pub type ByteStream = std::pin::Pin<Box<dyn Stream<Item = Result<Bytes, LlmError>> + Send>>;

/// A POST request ready for the transport.
#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpRequest {
    /// Build a JSON POST with `content-type` plus the provider auth headers.
    pub fn json(
        url: impl Into<String>,
        mut headers: Vec<(String, String)>,
        body: &Value,
    ) -> Result<Self, LlmError> {
        headers.insert(
            0,
            ("content-type".to_string(), "application/json".to_string()),
        );
        let body = serde_json::to_vec(body)
            .map_err(|err| LlmError::config(format!("cannot encode request body: {err}")))?;
        Ok(Self {
            url: url.into(),
            headers,
            body,
        })
    }
}

/// A response whose body is consumed incrementally.
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub body: ByteStream,
}

/// Swap-in point for the HTTP stack.
pub trait Transport: Send + Sync {
    fn send<'a>(
        &'a self,
        request: HttpRequest,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<HttpResponse, LlmError>>;
}

/// reqwest + rustls implementation (PLAN.md §1.2: no OpenSSL).
pub struct ReqwestTransport {
    client: reqwest::Client,
}

impl ReqwestTransport {
    pub fn new() -> Result<Self, LlmError> {
        let client = reqwest::Client::builder()
            // No client-wide timeout: the caller supplies per-request and idle
            // deadlines, matching fetch's "proxy owns the clock" behaviour.
            .build()
            .map_err(|err| LlmError::config(format!("failed to build HTTP client: {err}")))?;
        Ok(Self { client })
    }

    pub fn with_client(client: reqwest::Client) -> Self {
        Self { client }
    }
}

impl Transport for ReqwestTransport {
    fn send<'a>(
        &'a self,
        request: HttpRequest,
        cancel: CancellationToken,
    ) -> BoxFuture<'a, Result<HttpResponse, LlmError>> {
        Box::pin(async move {
            if cancel.is_cancelled() {
                return Err(LlmError::cancelled());
            }
            let mut builder = self.client.post(&request.url).body(request.body);
            for (name, value) in &request.headers {
                builder = builder.header(name.as_str(), value.as_str());
            }
            let response = tokio::select! {
                _ = cancel.cancelled() => return Err(LlmError::cancelled()),
                result = builder.send() => result.map_err(|err| {
                    LlmError::transport(format!("LLM transport error: {err}"))
                })?,
            };
            let status = response.status();
            let status_text = status.canonical_reason().unwrap_or("").to_string();
            let body = response.bytes_stream().map(|chunk| {
                chunk.map_err(|err| {
                    LlmError::transport(format!("LLM stream transport error: {err}"))
                })
            });
            Ok(HttpResponse {
                status: status.as_u16(),
                status_text,
                body: Box::pin(body),
            })
        })
    }
}

/// Send with the optional header deadline. Cancellation wins over the timeout.
pub async fn send_with_timeout(
    transport: &dyn Transport,
    request: HttpRequest,
    cancel: &CancellationToken,
    timeout: Option<Duration>,
) -> Result<HttpResponse, LlmError> {
    let send = transport.send(request, cancel.clone());
    match timeout {
        Some(limit) => match tokio::time::timeout(limit, send).await {
            Ok(result) => result,
            Err(_) => Err(LlmError::request_timeout(limit.as_millis())),
        },
        None => send.await,
    }
}

/// Read an error body for the message. Bounded so a multi-MB HTML page cannot
/// be buffered; stops early when the run is cancelled.
pub async fn read_error_body(
    mut body: ByteStream,
    cancel: &CancellationToken,
    limit: usize,
) -> String {
    let mut buffer: Vec<u8> = Vec::new();
    loop {
        if cancel.is_cancelled() {
            break;
        }
        let chunk = tokio::select! {
            _ = cancel.cancelled() => break,
            chunk = body.next() => chunk,
        };
        match chunk {
            Some(Ok(bytes)) => {
                let room = limit.saturating_sub(buffer.len());
                if room == 0 {
                    break;
                }
                let take = room.min(bytes.len());
                buffer.extend_from_slice(&bytes[..take]);
                if take < bytes.len() {
                    break;
                }
            }
            Some(Err(_)) | None => break,
        }
    }
    String::from_utf8_lossy(&buffer).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_request_adds_content_type_first() {
        let request = HttpRequest::json(
            "http://x/v1/chat/completions",
            vec![("authorization".to_string(), "Bearer k".to_string())],
            &json!({"model": "m"}),
        )
        .expect("request");
        assert_eq!(
            request.headers[0],
            ("content-type".to_string(), "application/json".to_string())
        );
        assert_eq!(request.body, br#"{"model":"m"}"#.to_vec());
    }

    #[test]
    fn reqwest_transport_builds() {
        assert!(ReqwestTransport::new().is_ok());
    }
}
