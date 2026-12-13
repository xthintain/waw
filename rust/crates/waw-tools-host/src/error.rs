//! Errors surfaced by the sidecar client.
//!
//! Display strings mirror `tui/src/host/native-tools/waw-tools.ts` so a caller
//! that already turns `error.message` into a tool result keeps the same text
//! after execution moves from the TS client to this crate. In particular the
//! timeout sentence is byte-for-byte `${method} timed out after ${timeoutMs}ms`
//! and the frame errors quote the TS wording.

use crate::frame::FrameError;

/// Failure to start, drive, or decode a `waw-tools` call.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum HostError {
    /// The binary is absent (or the host was built with no path).
    #[error("{0}")]
    Unavailable(String),

    /// `Command::spawn` failed.
    #[error("waw-tools spawn failed: {0}")]
    Spawn(String),

    /// The child exited or the client was closed; pending calls failed.
    #[error("waw-tools rpc closed")]
    Closed,

    /// The child closed stdout before answering.
    #[error("waw-tools stdout ended")]
    StdoutEnded,

    /// The caller's token was cancelled before the request was sent.
    #[error("aborted")]
    Aborted,

    /// The request was not answered within its budget. `request_id` is kept for
    /// diagnostics but does not appear in the message, which stays identical to
    /// the TS client's.
    #[error("{method} timed out after {timeout_ms}ms")]
    Timeout {
        request_id: String,
        method: String,
        timeout_ms: u64,
    },

    /// An outgoing body exceeded [`crate::frame::MAX_FRAME`].
    #[error("waw-tools frame too large ({bytes} bytes)")]
    FrameTooLarge { bytes: usize },

    /// A received frame length was zero or above the limit.
    #[error("invalid waw-tools frame size {size}")]
    InvalidFrameSize { size: usize },

    /// A `call` result was not a JSON object.
    #[error("waw-tools {name} returned a non-object result")]
    NonObjectResult { name: String },

    /// A `call` result object had no `content` array.
    #[error("waw-tools {name} returned without content")]
    MissingContent { name: String },

    /// An I/O or serialization failure on the pipe.
    #[error("{0}")]
    Transport(String),

    /// The sidecar answered `ok: false`; the message is its error text, or
    /// `${method} failed` when the error string was empty.
    #[error("{0}")]
    Remote(String),
}

impl From<FrameError> for HostError {
    fn from(error: FrameError) -> Self {
        match error {
            FrameError::TooLarge { bytes } => Self::FrameTooLarge { bytes },
            FrameError::InvalidSize { size } => Self::InvalidFrameSize { size },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timeout_text_matches_the_ts_client() {
        let error = HostError::Timeout {
            request_id: "id".into(),
            method: "call".into(),
            timeout_ms: 60_000,
        };
        assert_eq!(error.to_string(), "call timed out after 60000ms");
    }

    #[test]
    fn frame_texts_match_the_ts_client() {
        assert_eq!(
            HostError::from(FrameError::TooLarge { bytes: 10 }).to_string(),
            "waw-tools frame too large (10 bytes)"
        );
        assert_eq!(
            HostError::from(FrameError::InvalidSize { size: 0 }).to_string(),
            "invalid waw-tools frame size 0"
        );
    }
}
