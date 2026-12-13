//! Folding interleaved reasoning and think-tag blocks into an ordered
//! thinking / content stream.
//!
//! Port of `packages/llm-compat/src/wire/think-stream.ts`: the tag parser
//! tolerates a tag split across chunks, and the mixer holds content back until
//! the turn ends when `stream_content` is false. A tool round's planning prose
//! then lands in `thinking` instead of becoming visible assistant text.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ThinkPart {
    Thinking(String),
    Text(String),
}

const THINK_OPEN: &str = concat!("<", "think", ">");
const THINK_CLOSE: &str = concat!("</", "think", ">");

/// Streaming think-tag splitter, including a tag split across chunks.
#[derive(Debug, Default)]
pub struct ThinkTagParser {
    buffer: String,
    in_think: bool,
}

impl ThinkTagParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, chunk: &str) -> Vec<ThinkPart> {
        if chunk.is_empty() {
            return Vec::new();
        }
        self.buffer.push_str(chunk);
        self.drain(false)
    }

    pub fn finish(&mut self) -> Vec<ThinkPart> {
        self.drain(true)
    }

    fn drain(&mut self, eof: bool) -> Vec<ThinkPart> {
        let mut out = Vec::new();
        loop {
            if self.in_think {
                if let Some(index) = self.buffer.find(THINK_CLOSE) {
                    let thinking = self.buffer[..index].to_string();
                    if !thinking.is_empty() {
                        out.push(ThinkPart::Thinking(thinking));
                    }
                    self.buffer = self.buffer[index + THINK_CLOSE.len()..].to_string();
                    self.in_think = false;
                    continue;
                }
                if eof {
                    if !self.buffer.is_empty() {
                        out.push(ThinkPart::Thinking(std::mem::take(&mut self.buffer)));
                    }
                    break;
                }
                let keep = keep_suffix(&self.buffer, THINK_CLOSE);
                let emit_len = self.buffer.len() - keep.len();
                let emit = self.buffer[..emit_len].to_string();
                self.buffer = keep;
                if !emit.is_empty() {
                    out.push(ThinkPart::Thinking(emit));
                }
                break;
            }
            if let Some(index) = self.buffer.find(THINK_OPEN) {
                let text = self.buffer[..index].to_string();
                if !text.is_empty() {
                    out.push(ThinkPart::Text(text));
                }
                self.buffer = self.buffer[index + THINK_OPEN.len()..].to_string();
                self.in_think = true;
                continue;
            }
            if eof {
                if !self.buffer.is_empty() {
                    out.push(ThinkPart::Text(std::mem::take(&mut self.buffer)));
                }
                break;
            }
            let keep = keep_suffix(&self.buffer, THINK_OPEN);
            let emit_len = self.buffer.len() - keep.len();
            let emit = self.buffer[..emit_len].to_string();
            self.buffer = keep;
            if !emit.is_empty() {
                out.push(ThinkPart::Text(emit));
            }
            break;
        }
        out
    }
}

fn keep_suffix(buffer: &str, token: &str) -> String {
    let max = buffer.len().min(token.len().saturating_sub(1));
    for n in (1..=max).rev() {
        if !buffer.is_char_boundary(buffer.len() - n) {
            continue;
        }
        let suffix = &buffer[buffer.len() - n..];
        if token.starts_with(suffix) {
            return suffix.to_string();
        }
    }
    String::new()
}

/// Reasoning is streamed as thinking immediately; content either streams
/// through (`stream_content`) or is held until [`ReasoningStreamMixer::finish`].
#[derive(Debug)]
pub struct ReasoningStreamMixer {
    tags: ThinkTagParser,
    pending_text: String,
    stream_content: bool,
}

impl ReasoningStreamMixer {
    pub fn new(stream_content: bool) -> Self {
        Self {
            tags: ThinkTagParser::new(),
            pending_text: String::new(),
            stream_content,
        }
    }

    pub fn push(&mut self, reasoning: Option<&str>, content: Option<&str>) -> Vec<ThinkPart> {
        let mut out = Vec::new();
        if let Some(reasoning) = reasoning.filter(|text| !text.is_empty()) {
            out.push(ThinkPart::Thinking(reasoning.to_string()));
        }
        let Some(content) = content.filter(|text| !text.is_empty()) else {
            return out;
        };
        for part in self.tags.push(content) {
            match part {
                ThinkPart::Thinking(_) => out.push(part),
                ThinkPart::Text(text) => {
                    if self.stream_content {
                        out.push(ThinkPart::Text(text));
                    } else {
                        self.pending_text.push_str(&text);
                    }
                }
            }
        }
        out
    }

    /// Drain the tag parser and release any held text as `as_thinking`.
    pub fn finish(&mut self, as_thinking: bool) -> Vec<ThinkPart> {
        let mut out = Vec::new();
        for part in self.tags.finish() {
            match part {
                ThinkPart::Thinking(_) => out.push(part),
                ThinkPart::Text(text) => {
                    if self.stream_content {
                        out.push(ThinkPart::Text(text));
                    } else {
                        self.pending_text.push_str(&text);
                    }
                }
            }
        }
        if !self.pending_text.is_empty() {
            let text = std::mem::take(&mut self.pending_text);
            out.push(if as_thinking {
                ThinkPart::Thinking(text)
            } else {
                ThinkPart::Text(text)
            });
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(parts: &[ThinkPart]) -> Vec<&str> {
        parts
            .iter()
            .map(|part| match part {
                ThinkPart::Thinking(text) | ThinkPart::Text(text) => text.as_str(),
            })
            .collect()
    }

    #[test]
    fn tag_split_across_chunks_is_recognized() {
        let mut parser = ThinkTagParser::new();
        let mut parts = parser.push("<thi");
        parts.extend(parser.push("nk>plan</thi"));
        parts.extend(parser.push("nk>answer"));
        parts.extend(parser.finish());
        assert_eq!(texts(&parts), vec!["plan", "answer"]);
        assert!(matches!(parts[0], ThinkPart::Thinking(_)));
        assert!(matches!(parts[1], ThinkPart::Text(_)));
    }

    #[test]
    fn mixer_holds_content_until_finish() {
        let mut mixer = ReasoningStreamMixer::new(false);
        assert!(mixer.push(None, Some("planning")).is_empty());
        assert_eq!(mixer.push(Some("step"), None).len(), 1);
        let parts = mixer.finish(true);
        assert_eq!(parts, vec![ThinkPart::Thinking("planning".to_string())]);
    }

    #[test]
    fn mixer_streams_content_when_asked() {
        let mut mixer = ReasoningStreamMixer::new(true);
        let parts = mixer.push(None, Some("hello"));
        assert_eq!(parts, vec![ThinkPart::Text("hello".to_string())]);
        assert!(mixer.finish(false).is_empty());
    }

    #[test]
    fn mixer_keeps_think_tag_content_as_thinking() {
        let mut mixer = ReasoningStreamMixer::new(false);
        let tag_open = concat!("<", "think", ">");
        let tag_close = concat!("</", "think", ">");
        let content = format!("a {tag_open}b{tag_close} c");
        let mut parts = mixer.push(None, Some(&content));
        parts.extend(mixer.finish(false));
        assert_eq!(
            parts,
            vec![
                ThinkPart::Thinking("b".to_string()),
                ThinkPart::Text("a  c".to_string()),
            ]
        );
    }
}
