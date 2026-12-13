//! Incremental Server-Sent Events decoder.
//!
//! The decoder never assumes that one network read contains one JSON object:
//! bytes are buffered until a line terminator is present, and only complete
//! lines are decoded. A UTF-8 character split across two reads therefore stays
//! intact (line finding happens on bytes), while a line that is not valid UTF-8
//! is skipped as malformed instead of poisoning the rest of the stream.
//!
//! Event semantics follow what the existing TypeScript parsers consume:
//! `data:` values are trimmed like `line.slice(5).trim()`, repeated `data:`
//! fields are exposed separately (OpenAI processes each; Anthropic keeps the
//! last, matching its `handleBlock`), and a pending event is flushed at EOF even
//! when the final newline is missing.

/// One dispatched SSE event block.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SseEvent {
    /// `event:` field of the block, when the server sent one.
    pub event: Option<String>,
    /// Every `data:` payload in wire order, each trimmed.
    pub data_lines: Vec<String>,
}

impl SseEvent {
    /// The payload Anthropic's last-wins block parser would read.
    pub fn data(&self) -> &str {
        self.data_lines.last().map(String::as_str).unwrap_or("")
    }
}

#[derive(Debug, Default)]
pub struct SseDecoder {
    buffer: Vec<u8>,
    event: Option<String>,
    data_lines: Vec<String>,
}

impl SseDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Append network bytes and return every event completed by them.
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(line) = self.take_line() {
            self.process_line(&line, &mut events);
        }
        events
    }

    /// Flush the trailing partial line (if any) and the pending event block.
    ///
    /// The Anthropic parser deliberately parsed the leftover buffer at EOF:
    /// a stream whose last event is followed by a single newline instead of the
    /// usual blank line used to lose its terminal `message_stop` or `error`.
    pub fn finish(&mut self) -> Vec<SseEvent> {
        let mut events = Vec::new();
        if !self.buffer.is_empty() {
            let line = std::mem::take(&mut self.buffer);
            self.process_line(&line, &mut events);
        }
        self.dispatch(&mut events);
        events
    }

    fn take_line(&mut self) -> Option<Vec<u8>> {
        let end = self.buffer.iter().position(|b| *b == b'\n')?;
        let mut line: Vec<u8> = self.buffer.drain(..=end).collect();
        line.pop(); // '\n'
        if line.last() == Some(&b'\r') {
            line.pop();
        }
        Some(line)
    }

    fn process_line(&mut self, line: &[u8], out: &mut Vec<SseEvent>) {
        if line.is_empty() {
            self.dispatch(out);
            return;
        }
        // A comment or non-UTF-8 line cannot carry a JSON payload; dropping it
        // is what the TS parsers do (they only look at `data:` lines).
        let Ok(text) = std::str::from_utf8(line) else {
            return;
        };
        if text.starts_with(':') {
            return;
        }
        let (field, value) = match text.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (text, ""),
        };
        match field {
            "event" => self.event = Some(value.trim().to_string()),
            "data" => self.data_lines.push(value.trim().to_string()),
            // `id:`, `retry:` and unknown fields are not part of either wire.
            _ => {}
        }
    }

    fn dispatch(&mut self, out: &mut Vec<SseEvent>) {
        if self.data_lines.is_empty() {
            // Error-only events without data are ignored by both parsers.
            self.event = None;
            return;
        }
        out.push(SseEvent {
            event: self.event.take(),
            data_lines: std::mem::take(&mut self.data_lines),
        });
    }
}

/// Parse a whole SSE document. Test/utility helper; production code feeds
/// network chunks into [`SseDecoder`].
pub fn decode_all(raw: &[u8]) -> Vec<SseEvent> {
    let mut decoder = SseDecoder::new();
    let mut events = decoder.feed(raw);
    events.extend(decoder.finish());
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_at_every_byte_boundary_is_lossless() {
        let raw = b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"text\":\"\xe4\xbd\xa0\xe5\xa5\xbd\"}\n\ndata: [DONE]\n\n";
        let expected = decode_all(raw);
        assert_eq!(expected.len(), 2);
        for split in 0..=raw.len() {
            let mut decoder = SseDecoder::new();
            let mut events = decoder.feed(&raw[..split]);
            events.extend(decoder.feed(&raw[split..]));
            events.extend(decoder.finish());
            assert_eq!(events, expected, "split at {split}");
        }
    }

    #[test]
    fn crlf_and_comments_are_handled() {
        let mut decoder = SseDecoder::new();
        let events = decoder
            .feed(b": ping\r\nevent: message_stop\r\ndata: {\"type\":\"message_stop\"}\r\n\r\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event.as_deref(), Some("message_stop"));
        assert_eq!(events[0].data(), "{\"type\":\"message_stop\"}");
    }

    #[test]
    fn data_without_trailing_blank_line_is_flushed_at_eof() {
        let mut decoder = SseDecoder::new();
        assert!(decoder.feed(b"data: {\"a\":1}").is_empty());
        let events = decoder.finish();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data(), "{\"a\":1}");
    }

    #[test]
    fn repeated_data_lines_are_kept_in_order() {
        let events = decode_all(b"data: first\ndata: second\n\n");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data_lines, vec!["first", "second"]);
        assert_eq!(events[0].data(), "second");
    }

    #[test]
    fn invalid_utf8_line_is_skipped_without_losing_later_events() {
        let mut raw = vec![0xff, 0xfe, b'\n'];
        raw.extend_from_slice(b"data: ok\n\n");
        let events = decode_all(&raw);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].data(), "ok");
    }

    #[test]
    fn space_after_colon_is_optional() {
        let events = decode_all(b"data:no-space\n\ndata:  padded  \n\n");
        assert_eq!(events[0].data(), "no-space");
        assert_eq!(events[1].data(), "padded");
    }
}
