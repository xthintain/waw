//! Retry policy and retraction accounting.
//!
//! Port of `packages/llm-compat/src/retry.ts`. This module owns only the
//! policy (what is worth retrying, how long to wait); the run loop decides
//! where to apply it. The web agent streams immediately, so before re-issuing
//! it must retract what the failed attempt already sent — [`StreamRetraction`]
//! counts that from the adapter's own items.

use crate::cancel::CancellationToken;
use crate::types::StreamItem;

/// Retries AFTER the first failure (five reconnects).
pub const LLM_RETRY_ATTEMPTS: u32 = 5;
/// First wait before a retry.
pub const LLM_RETRY_BASE_MS: u64 = 3_000;
/// No wait ever exceeds this, however many retries are spent.
pub const LLM_RETRY_MAX_MS: u64 = 30_000;

/// Wait before retry `retry` (1-based): 3s, 6s, 12s, 24s, 30s.
pub fn llm_retry_delay_ms(retry: u32) -> u64 {
    let exponent = retry.saturating_sub(1).min(31);
    LLM_RETRY_BASE_MS
        .saturating_mul(1u64 << exponent)
        .min(LLM_RETRY_MAX_MS)
}

/// Tunable policy; tests can shrink the waits instead of sleeping.
#[derive(Debug, Clone, Copy)]
pub struct RetryPolicy {
    /// Retries after the first failure.
    pub attempts: u32,
    pub base_ms: u64,
    pub max_ms: u64,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            attempts: LLM_RETRY_ATTEMPTS,
            base_ms: LLM_RETRY_BASE_MS,
            max_ms: LLM_RETRY_MAX_MS,
        }
    }
}

impl RetryPolicy {
    pub fn delay_ms(&self, retry: u32) -> u64 {
        let exponent = retry.saturating_sub(1).min(31);
        self.base_ms
            .saturating_mul(1u64 << exponent)
            .min(self.max_ms)
    }

    /// Sleep, waking early when the run is cancelled (the caller then throws
    /// the original error rather than retrying).
    pub async fn wait(&self, delay_ms: u64, cancel: &CancellationToken) {
        if cancel.is_cancelled() || delay_ms == 0 {
            return;
        }
        tokio::select! {
            _ = cancel.cancelled() => {}
            _ = tokio::time::sleep(std::time::Duration::from_millis(delay_ms)) => {}
        }
    }
}

/// How much of one attempt has already been surfaced to a streaming client, so
/// a retry can retract exactly that much.
///
/// Counts match the TS `String.length` (UTF-16 code units), because the
/// frontend slices the displayed message by that number. The caller may still
/// adjust the text count for sanitization (the agent strips tool JSON before
/// pushing text), exactly as `agent-runner` does.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StreamRetraction {
    pub text_chars: usize,
    pub thinking_chars: usize,
}

impl StreamRetraction {
    pub fn observe(&mut self, item: &StreamItem) {
        match item {
            StreamItem::Text { text } => self.text_chars += utf16_len(text),
            StreamItem::Thinking { text } => self.thinking_chars += utf16_len(text),
            StreamItem::ToolCall { .. } | StreamItem::Usage { .. } | StreamItem::Finish(_) => {}
        }
    }

    pub fn is_empty(&self) -> bool {
        self.text_chars == 0 && self.thinking_chars == 0
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn delay_sequence_is_capped() {
        let delays: Vec<u64> = (1..=7).map(llm_retry_delay_ms).collect();
        assert_eq!(
            delays,
            vec![3_000, 6_000, 12_000, 24_000, 30_000, 30_000, 30_000]
        );
    }

    #[test]
    fn policy_delay_uses_its_own_base() {
        let policy = RetryPolicy {
            attempts: 2,
            base_ms: 10,
            max_ms: 25,
        };
        assert_eq!(policy.delay_ms(1), 10);
        assert_eq!(policy.delay_ms(2), 20);
        assert_eq!(policy.delay_ms(3), 25);
    }

    #[tokio::test]
    async fn wait_returns_immediately_when_cancelled() {
        let policy = RetryPolicy::default();
        let cancel = CancellationToken::new();
        cancel.cancel();
        tokio::time::timeout(Duration::from_millis(50), policy.wait(30_000, &cancel))
            .await
            .expect("cancelled wait returns");
    }

    #[test]
    fn retraction_counts_utf16_units() {
        let mut retraction = StreamRetraction::default();
        retraction.observe(&StreamItem::text("ab"));
        retraction.observe(&StreamItem::thinking("🙂"));
        retraction.observe(&StreamItem::usage(Some(1), Some(1)));
        assert_eq!(retraction.text_chars, 2);
        assert_eq!(retraction.thinking_chars, 2); // surrogate pair, like JS .length
        assert!(!retraction.is_empty());
    }
}
