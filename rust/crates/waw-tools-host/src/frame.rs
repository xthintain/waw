//! The 4-byte big-endian length + JSON framing used by `native/waw-tools`.
//!
//! This mirrors `native/waw-tools/src/protocol.rs` and the TS host
//! (`tui/src/host/native-tools/waw-tools.ts`):
//!
//! - one frame is a `u32` big-endian body length followed by one UTF-8 JSON
//!   object;
//! - a body longer than [`MAX_FRAME`] is rejected before it is written
//!   (`waw-tools frame too large (...)`);
//! - a received length of `0` or above [`MAX_FRAME`] is fatal for the
//!   connection (`invalid waw-tools frame size ...`), because the reader can no
//!   longer find the next frame boundary.
//!
//! A body that is the right length but not valid JSON is *not* fatal: it cannot
//! be matched to a request, so the reader skips it and keeps going. That is the
//! TS behaviour and the reason [`decode_frame`] only returns the body bytes —
//! parsing belongs to the caller.

/// Largest accepted frame body, matching the sidecar's own limit (16 MiB).
pub const MAX_FRAME: usize = 16 << 20;

/// A framing failure that makes the stream unrecoverable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    /// An outgoing body exceeds [`MAX_FRAME`].
    TooLarge { bytes: usize },
    /// A received length is zero or exceeds [`MAX_FRAME`].
    InvalidSize { size: usize },
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge { bytes } => {
                write!(formatter, "waw-tools frame too large ({bytes} bytes)")
            }
            Self::InvalidSize { size } => {
                write!(formatter, "invalid waw-tools frame size {size}")
            }
        }
    }
}

impl std::error::Error for FrameError {}

/// Prefix one JSON body with its big-endian length.
pub fn encode_frame(body: &[u8]) -> Result<Vec<u8>, FrameError> {
    if body.len() > MAX_FRAME {
        return Err(FrameError::TooLarge { bytes: body.len() });
    }
    let mut frame = Vec::with_capacity(4 + body.len());
    frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
    frame.extend_from_slice(body);
    Ok(frame)
}

/// Take one complete body off the front of `buffer`, or `None` until more
/// bytes arrive. On success the consumed bytes are removed from `buffer`.
pub fn decode_frame(buffer: &mut Vec<u8>) -> Result<Option<Vec<u8>>, FrameError> {
    if buffer.len() < 4 {
        return Ok(None);
    }
    let size = u32::from_be_bytes([buffer[0], buffer[1], buffer[2], buffer[3]]) as usize;
    if size == 0 || size > MAX_FRAME {
        return Err(FrameError::InvalidSize { size });
    }
    if buffer.len() < 4 + size {
        return Ok(None);
    }
    let body = buffer[4..4 + size].to_vec();
    buffer.drain(..4 + size);
    Ok(Some(body))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_the_length_prefix() {
        let frame = encode_frame(br#"{"id":"1"}"#).unwrap();
        assert_eq!(&frame[..4], &(10u32).to_be_bytes());
        assert_eq!(&frame[4..], br#"{"id":"1"}"#);
    }

    #[test]
    fn decodes_partial_frames_without_consuming() {
        let frame = encode_frame(b"abcdef").unwrap();
        let mut buffer = frame[..3].to_vec();
        assert_eq!(decode_frame(&mut buffer).unwrap(), None);
        assert_eq!(buffer.len(), 3);

        buffer.extend_from_slice(&frame[3..8]);
        assert_eq!(decode_frame(&mut buffer).unwrap(), None);
        assert_eq!(buffer.len(), 8);

        buffer.extend_from_slice(&frame[8..]);
        assert_eq!(decode_frame(&mut buffer).unwrap(), Some(b"abcdef".to_vec()));
        assert!(buffer.is_empty());
    }

    #[test]
    fn decodes_consecutive_frames() {
        let mut buffer = encode_frame(b"one").unwrap();
        buffer.extend_from_slice(&encode_frame(b"two").unwrap());
        assert_eq!(decode_frame(&mut buffer).unwrap(), Some(b"one".to_vec()));
        assert_eq!(decode_frame(&mut buffer).unwrap(), Some(b"two".to_vec()));
        assert_eq!(decode_frame(&mut buffer).unwrap(), None);
    }

    #[test]
    fn rejects_zero_and_oversized_lengths() {
        let mut zero = vec![0u8; 4];
        assert_eq!(
            decode_frame(&mut zero),
            Err(FrameError::InvalidSize { size: 0 })
        );

        let mut oversized = ((MAX_FRAME as u32) + 1).to_be_bytes().to_vec();
        oversized.push(0);
        assert_eq!(
            decode_frame(&mut oversized),
            Err(FrameError::InvalidSize {
                size: MAX_FRAME + 1
            })
        );
    }

    #[test]
    fn rejects_an_oversized_body_before_writing() {
        let body = vec![b'x'; MAX_FRAME + 1];
        assert_eq!(
            encode_frame(&body),
            Err(FrameError::TooLarge {
                bytes: MAX_FRAME + 1
            })
        );
    }

    #[test]
    fn accepts_a_body_of_exactly_max_frame() {
        let body = vec![b'x'; MAX_FRAME];
        let frame = encode_frame(&body).unwrap();
        assert_eq!(frame.len(), MAX_FRAME + 4);
    }
}
