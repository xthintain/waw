//! A small cancellation handle, the Rust analogue of the TS `AbortSignal`.
//!
//! The caller keeps one clone and cancels it; the sidecar client observes the
//! other clone. Cancelling an in-flight call sends the sidecar a `cancel`
//! frame but does **not** settle the call: the sidecar's own result (or the
//! request timeout) still decides what the caller sees, exactly like
//! `WawToolsRpc.call` in the TS host. Settling early would change the model's
//! tool result from "cancelled by the run" to a transport error.
//!
//! The implementation is the same tiny `AtomicBool` + `Notify` pair used by
//! `waw-llm::cancel`; it is duplicated instead of shared because
//! `waw-contracts` is the only crate every other crate may depend on, and a
//! cancellation primitive does not belong in the wire-contract leaf.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tokio::sync::Notify;

#[derive(Debug, Default)]
struct Inner {
    cancelled: AtomicBool,
    notify: Notify,
}

/// Cloneable, idempotent cancellation handle.
#[derive(Debug, Clone, Default)]
pub struct CancellationToken {
    inner: Arc<Inner>,
}

impl CancellationToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// Mark the request cancelled and wake every waiter. Calling it twice is a
    /// no-op, matching `AbortController.abort()`.
    pub fn cancel(&self) {
        if !self.inner.cancelled.swap(true, Ordering::SeqCst) {
            self.inner.notify.notify_waiters();
        }
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    /// Resolve immediately when already cancelled, otherwise on the next
    /// `cancel()`. The `Notified` future is created before the flag check so a
    /// cancel between the two cannot be lost.
    pub async fn cancelled(&self) {
        loop {
            let notified = self.inner.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
            if self.is_cancelled() {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn wakes_waiters_and_is_idempotent() {
        let token = CancellationToken::new();
        let waiting = token.clone();
        let task = tokio::spawn(async move { waiting.cancelled().await });

        tokio::time::sleep(Duration::from_millis(10)).await;
        token.cancel();
        token.cancel();
        tokio::time::timeout(Duration::from_secs(1), task)
            .await
            .expect("waiter wakes")
            .expect("task did not panic");
        assert!(token.is_cancelled());
    }

    #[tokio::test]
    async fn already_cancelled_resolves_without_a_wake() {
        let token = CancellationToken::new();
        token.cancel();
        tokio::time::timeout(Duration::from_millis(100), token.cancelled())
            .await
            .expect("immediate");
    }
}
