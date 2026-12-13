//! Errors raised by the provider adapters, with the same user-visible text the
//! TypeScript `@waw/llm-compat` layer emits.
//!
//! Text parity matters: the run loop copies `Display` into a `notice` frame and
//! the UI shows it verbatim, so a rewritten adapter that says “request failed”
//! where Node said `LLM request failed: 502 …` changes what users see. Each
//! constructor below mirrors the corresponding TS throw site one-for-one.
//!
//! API keys never appear here. The adapters only put credentials into request
//! headers; error messages carry status, URL and a bounded upstream body.

use std::fmt;

/// Machine-readable category. Callers branch on this (retry, wire retry) and
/// never parse [`LlmError::message`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// Socket/DNS/TLS/decode failure from the HTTP transport.
    Transport,
    /// Non-2xx upstream response.
    Http,
    /// Provider sent an in-stream `error` frame.
    Stream,
    /// Upstream answered in a different protocol than the adapter speaks.
    WireMismatch,
    /// Local request/response deadline elapsed.
    Timeout,
    /// Wire format selected in the Hub has no Rust adapter yet.
    UnsupportedWireFormat,
    /// The request could not be assembled (bad message history, config).
    Config,
    /// The caller cancelled the run.
    Cancelled,
}

/// Wire formats named on the observable mismatch error.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WireMismatch {
    /// Format the adapter was asked to speak (`openai_chat`, …).
    pub wire_format: &'static str,
    /// Format the upstream actually answered with.
    pub try_instead: &'static str,
}

/// One failed LLM request.
#[derive(Debug, Clone)]
pub struct LlmError {
    kind: ErrorKind,
    message: String,
    status: Option<u16>,
    wire_mismatch: Option<WireMismatch>,
}

impl LlmError {
    fn new(kind: ErrorKind, message: String) -> Self {
        Self {
            kind,
            message,
            status: None,
            wire_mismatch: None,
        }
    }

    /// `LLM request failed: {status} {statusText} ({url}) · {body}`.
    ///
    /// Mirrors `OpenAiChatWire::stream`'s throw. `status_text` is empty when the
    /// server speaks HTTP/2 without a reason phrase, which is exactly what
    /// Node's `res.statusText` reports in that case.
    pub fn openai_http(status: u16, status_text: &str, url: &str, body: &str) -> Self {
        let mut message = format!("LLM request failed: {status} {status_text} ({url})");
        if !body.is_empty() {
            message.push_str(" · ");
            message.push_str(&http_error_body_text(body));
        }
        Self {
            kind: ErrorKind::Http,
            message,
            status: Some(status),
            wire_mismatch: None,
        }
    }

    /// `Anthropic LLM failed: {status} {statusText} · {body}`.
    ///
    /// The Anthropic adapter never included the URL in this text; keep it that
    /// way so logs and notices compare byte-for-byte.
    pub fn anthropic_http(status: u16, status_text: &str, body: &str) -> Self {
        let mut message = format!("Anthropic LLM failed: {status} {status_text}");
        if !body.is_empty() {
            message.push_str(" · ");
            message.push_str(&http_error_body_text(body));
        }
        Self {
            kind: ErrorKind::Http,
            message,
            status: Some(status),
            wire_mismatch: None,
        }
    }

    /// `LLM stream error: {message}` (OpenAI chat error frame).
    pub fn openai_stream(message: &str) -> Self {
        Self::new(ErrorKind::Stream, format!("LLM stream error: {message}"))
    }

    /// `LLM stream error: {message} ({type})` (Anthropic error event).
    pub fn anthropic_stream(message: &str, error_type: Option<&str>) -> Self {
        let suffix = error_type
            .filter(|t| !t.is_empty())
            .map(|t| format!(" ({t})"))
            .unwrap_or_default();
        Self::new(
            ErrorKind::Stream,
            format!("LLM stream error: {message}{suffix}"),
        )
    }

    /// The typed protocol-mismatch error: the caller can retry with
    /// `wire_mismatch.try_instead` instead of showing an empty answer.
    pub fn wire_mismatch(
        wire_format: &'static str,
        try_instead: &'static str,
        detail: &str,
    ) -> Self {
        let message = format!(
            "Upstream answered with {try_instead} events while wireFormat={wire_format}. \
             Retry with wireFormat=\"{try_instead}\" (or fix the server route). {detail}"
        );
        Self {
            kind: ErrorKind::WireMismatch,
            message,
            status: None,
            wire_mismatch: Some(WireMismatch {
                wire_format,
                try_instead,
            }),
        }
    }

    /// `active provider wire format not supported: {wire}` (llm-hub.service.ts).
    pub fn unsupported_wire(wire: &str) -> Self {
        Self::new(
            ErrorKind::UnsupportedWireFormat,
            format!("active provider wire format not supported: {wire}"),
        )
    }

    /// Request/header deadline.
    pub fn request_timeout(ms: u128) -> Self {
        Self::new(
            ErrorKind::Timeout,
            format!("LLM request timed out after {ms}ms"),
        )
    }

    /// No SSE byte arrived within the configured idle window.
    pub fn stream_idle_timeout(ms: u128) -> Self {
        Self::new(
            ErrorKind::Timeout,
            format!("LLM stream timed out after {ms}ms without data"),
        )
    }

    /// HTTP transport failure (connect, TLS, body read).
    pub fn transport(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Transport, message.into())
    }

    /// Request assembly failure (bad history for the target wire).
    pub fn config(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Config, message.into())
    }

    /// The caller aborted the run.
    pub fn cancelled() -> Self {
        Self::new(ErrorKind::Cancelled, "LLM request aborted".to_string())
    }

    pub fn kind(&self) -> ErrorKind {
        self.kind
    }

    /// HTTP status when the failure came from a non-2xx response.
    pub fn status(&self) -> Option<u16> {
        self.status
    }

    pub fn wire_mismatch_info(&self) -> Option<WireMismatch> {
        self.wire_mismatch
    }

    /// Port of `isRetryableLlmError` (packages/llm-compat/src/retry.ts).
    ///
    /// Transport and timeout failures are retryable. HTTP failures follow the
    /// status policy: 408 / 409 / 429 / 5xx only. In-stream provider errors use
    /// the original needle lists; the extra Rust-native transport phrases
    /// (`connection refused`, `connection reset`, …) cover text `fetch` never
    /// produced and are documented as a transport-dialect difference.
    pub fn is_retryable(&self) -> bool {
        match self.kind {
            ErrorKind::Cancelled
            | ErrorKind::WireMismatch
            | ErrorKind::UnsupportedWireFormat
            | ErrorKind::Config => false,
            ErrorKind::Timeout | ErrorKind::Transport => true,
            ErrorKind::Http => match self.status {
                Some(status) => {
                    status == 408 || status == 409 || status == 429 || (500..=599).contains(&status)
                }
                None => true,
            },
            ErrorKind::Stream => {
                let lowered = self.message.to_lowercase();
                if NON_RETRYABLE.iter().any(|needle| lowered.contains(needle)) {
                    return false;
                }
                RETRYABLE.iter().any(|needle| lowered.contains(needle))
            }
        }
    }
}

impl fmt::Display for LlmError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LlmError {}

/// Port of the TS `NON_RETRYABLE` regex (lowercased needles).
const NON_RETRYABLE: &[&str] = &[
    "invalid_request_error",
    "authentication_error",
    "permission_error",
    "not_found_error",
    "context_length",
    "model_not_found",
    "unsupported wire format",
    "wire format not implemented",
    "aborted",
];

/// Port of the TS `RETRYABLE` regex plus Rust-native transport phrases.
const RETRYABLE: &[&str] = &[
    "api_error",
    "overloaded_error",
    "rate_limit",
    "connection lost",
    "timed out",
    "timeout",
    "econnreset",
    "econnrefused",
    "etimedout",
    "epipe",
    "eai_again",
    "socket hang up",
    "fetch failed",
    "other side closed",
    "network error",
    // reqwest/hyper phrasing (no Node fetch equivalent).
    "connection refused",
    "connection reset",
    "connection closed",
    "broken pipe",
    "unexpected eof",
];

/// Same bound/suffix as `httpErrorBodyText`: keep the provider's explanation
/// but stop a multi-MB HTML page from bloating the notice frame.
pub fn http_error_body_text(body: &str) -> String {
    const LIMIT: usize = 4_000;
    if body.len() <= LIMIT {
        return body.to_string();
    }
    let cut = floor_char_boundary(body, LIMIT);
    format!("{}…（错误响应过长，已截断）", &body[..cut])
}

/// `&body[..n]` panics when `n` is inside a multi-byte character; TS sliced
/// UTF-16 code units, so the exact cut point is not observable anyway.
fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn openai_http_message_matches_node_format() {
        let err = LlmError::openai_http(502, "Bad Gateway", "http://x/v1/chat", "upstream sad");
        assert_eq!(
            err.to_string(),
            "LLM request failed: 502 Bad Gateway (http://x/v1/chat) · upstream sad"
        );
        assert_eq!(err.status(), Some(502));
        assert!(err.is_retryable());
    }

    #[test]
    fn anthropic_http_message_omits_url() {
        let err = LlmError::anthropic_http(401, "Unauthorized", "");
        assert_eq!(err.to_string(), "Anthropic LLM failed: 401 Unauthorized");
        assert!(!err.is_retryable());
    }

    #[test]
    fn http_status_policy_matches_node() {
        for status in [408, 409, 429, 500, 503] {
            assert!(
                LlmError::openai_http(status, "", "u", "").is_retryable(),
                "{status}"
            );
        }
        for status in [400, 401, 403, 404, 422] {
            assert!(
                !LlmError::openai_http(status, "", "u", "").is_retryable(),
                "{status}"
            );
        }
    }

    #[test]
    fn stream_error_classification_uses_needles() {
        assert!(LlmError::openai_stream("server overloaded_error").is_retryable());
        assert!(LlmError::openai_stream("connection lost").is_retryable());
        assert!(!LlmError::openai_stream("invalid_request_error: bad model").is_retryable());
        assert!(!LlmError::anthropic_stream("nope", None).is_retryable());
    }

    #[test]
    fn wire_mismatch_is_not_retryable_and_carries_target() {
        let err = LlmError::wire_mismatch("openai_chat", "openai_responses", "first");
        assert!(!err.is_retryable());
        let info = err.wire_mismatch_info().expect("typed mismatch");
        assert_eq!(info.wire_format, "openai_chat");
        assert_eq!(info.try_instead, "openai_responses");
    }

    #[test]
    fn error_body_is_bounded_on_a_char_boundary() {
        let body = "错".repeat(3_000);
        let text = http_error_body_text(&body);
        assert!(text.ends_with("…（错误响应过长，已截断）"));
        // 4000 bytes floor to 1333 chars of the 3-byte character.
        assert!(text.starts_with(&"错".repeat(1_333)));
    }
}
