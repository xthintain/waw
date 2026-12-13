//! 50 ms text coalescing, ported from
//! `services/agent-service/src/business/agent-gateway/token-coalesce.ts`.
//!
//! Consecutive `token` (or `thinking`) deltas are merged into one frame before
//! they hit the wire; the protocol semantics do not change. Cross-kind pushes
//! flush the other buffer first, so the client never receives a later-kind
//! frame before the text that preceded it:
//!
//! - `token` flushes pending `thinking`
//! - `thinking` flushes pending `token`
//! - any other event flushes both
//!
//! The window is driven by the injected clock rather than an internal timer.
//! The run loop calls [`RunTextCoalescer::flush_due`] at every stream boundary;
//! hosts that need wall-clock flushing run a 50 ms ticker that calls it too.
//! This keeps tests deterministic while preserving the observable 50 ms rule
//! (the deadline is set by the first push of a burst, exactly like Node's
//! `setTimeout` created on the first push).

use waw_contracts::AgentStreamEvent;

/// Default coalescing window, matching `TOKEN_COALESCE_MS` in Node.
pub const TOKEN_COALESCE_MS: u64 = 50;

/// Which stream a buffer belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextKind {
    Token,
    Thinking,
}

impl TextKind {
    fn event(self, text: String, request_id: String) -> AgentStreamEvent {
        match self {
            Self::Token => AgentStreamEvent::Token { text, request_id },
            Self::Thinking => AgentStreamEvent::Thinking { text, request_id },
        }
    }
}

/// One kind's buffer.
#[derive(Debug)]
pub struct StreamTextCoalescer {
    kind: TextKind,
    window_ms: u64,
    buffer: String,
    request_id: String,
    deadline_ms: Option<u64>,
}

impl StreamTextCoalescer {
    pub fn new(kind: TextKind, window_ms: u64) -> Self {
        Self {
            kind,
            window_ms,
            buffer: String::new(),
            request_id: String::new(),
            deadline_ms: None,
        }
    }

    /// Append a delta. The flush deadline is set by the first push of a burst
    /// and is never extended by later pushes (Node starts one timer per burst).
    pub fn push(&mut self, text: &str, request_id: &str, now_ms: u64) {
        if self.buffer.is_empty() {
            self.deadline_ms = Some(now_ms.saturating_add(self.window_ms));
        }
        self.buffer.push_str(text);
        self.request_id.clear();
        self.request_id.push_str(request_id);
    }

    /// Emit the buffer if its window has elapsed.
    pub fn take_due(&mut self, now_ms: u64) -> Option<AgentStreamEvent> {
        match self.deadline_ms {
            Some(deadline) if now_ms >= deadline => self.flush(),
            _ => None,
        }
    }

    /// Emit the buffer now.
    pub fn flush(&mut self) -> Option<AgentStreamEvent> {
        self.deadline_ms = None;
        if self.buffer.is_empty() {
            return None;
        }
        let text = std::mem::take(&mut self.buffer);
        let request_id = std::mem::take(&mut self.request_id);
        Some(self.kind.event(text, request_id))
    }

    /// Drop unflushed text (a reconnect snapshot already carries it).
    pub fn discard(&mut self) {
        self.deadline_ms = None;
        self.buffer.clear();
    }

    pub fn pending(&self) -> bool {
        !self.buffer.is_empty()
    }

    pub fn kind(&self) -> TextKind {
        self.kind
    }
}

/// The token/thinking pair the run pipeline owns.
#[derive(Debug)]
pub struct RunTextCoalescer {
    token: StreamTextCoalescer,
    thinking: StreamTextCoalescer,
}

impl Default for RunTextCoalescer {
    fn default() -> Self {
        Self::new(TOKEN_COALESCE_MS)
    }
}

impl RunTextCoalescer {
    pub fn new(window_ms: u64) -> Self {
        Self {
            token: StreamTextCoalescer::new(TextKind::Token, window_ms),
            thinking: StreamTextCoalescer::new(TextKind::Thinking, window_ms),
        }
    }

    /// Push a `token` delta: flush pending thinking first, then buffer.
    pub fn push_token(
        &mut self,
        text: &str,
        request_id: &str,
        now_ms: u64,
    ) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(1);
        events.extend(self.thinking.flush());
        self.token.push(text, request_id, now_ms);
        events
    }

    /// Push a `thinking` delta: flush pending token first, then buffer.
    pub fn push_thinking(
        &mut self,
        text: &str,
        request_id: &str,
        now_ms: u64,
    ) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(1);
        events.extend(self.token.flush());
        self.thinking.push(text, request_id, now_ms);
        events
    }

    /// Emit every buffer whose window has elapsed. Order is thinking then
    /// token, matching the Node "flush both" sequence.
    pub fn flush_due(&mut self, now_ms: u64) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(2);
        events.extend(self.thinking.take_due(now_ms));
        events.extend(self.token.take_due(now_ms));
        events
    }

    /// Emit everything now (terminal events, run teardown).
    pub fn flush_all(&mut self) -> Vec<AgentStreamEvent> {
        let mut events = Vec::with_capacity(2);
        events.extend(self.thinking.flush());
        events.extend(self.token.flush());
        events
    }

    pub fn discard(&mut self) {
        self.thinking.discard();
        self.token.discard();
    }

    pub fn pending(&self) -> bool {
        self.thinking.pending() || self.token.pending()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn token(text: &str) -> AgentStreamEvent {
        AgentStreamEvent::Token {
            text: text.to_string(),
            request_id: "r1".to_string(),
        }
    }

    fn thinking(text: &str) -> AgentStreamEvent {
        AgentStreamEvent::Thinking {
            text: text.to_string(),
            request_id: "r1".to_string(),
        }
    }

    #[test]
    fn same_kind_merges_within_the_window() {
        let mut coalescer = StreamTextCoalescer::new(TextKind::Token, 50);
        coalescer.push("a", "r1", 0);
        coalescer.push("b", "r1", 40);
        assert_eq!(coalescer.take_due(49), None);
        assert_eq!(coalescer.take_due(50), Some(token("ab")));
        assert!(!coalescer.pending());
    }

    #[test]
    fn a_new_burst_gets_a_fresh_deadline() {
        let mut coalescer = StreamTextCoalescer::new(TextKind::Thinking, 50);
        coalescer.push("a", "r1", 0);
        assert_eq!(coalescer.take_due(50), Some(thinking("a")));
        coalescer.push("b", "r1", 51);
        assert_eq!(coalescer.take_due(99), None);
        assert_eq!(coalescer.take_due(101), Some(thinking("b")));
    }

    #[test]
    fn discard_drops_text_without_emitting() {
        let mut coalescer = StreamTextCoalescer::new(TextKind::Token, 50);
        coalescer.push("secret", "r1", 0);
        coalescer.discard();
        assert!(!coalescer.pending());
        assert_eq!(coalescer.take_due(100), None);
    }

    #[test]
    fn token_flushes_pending_thinking_first() {
        let mut coalescer = RunTextCoalescer::new(50);
        assert!(coalescer.push_thinking("think", "r1", 0).is_empty());
        assert_eq!(
            coalescer.push_token("answer", "r1", 1),
            vec![thinking("think")]
        );
    }

    #[test]
    fn thinking_flushes_pending_token_first() {
        let mut coalescer = RunTextCoalescer::new(50);
        assert!(coalescer.push_token("answer", "r1", 0).is_empty());
        assert_eq!(
            coalescer.push_thinking("think", "r1", 1),
            vec![token("answer")]
        );
    }

    #[test]
    fn flush_all_orders_thinking_before_token() {
        let mut coalescer = RunTextCoalescer::new(50);
        coalescer.push_token("answer", "r1", 0);
        // Only one kind can be pending at a time, but flush_all must still be
        // deterministic if that invariant ever changes.
        assert_eq!(coalescer.flush_all(), vec![token("answer")]);
    }
}
