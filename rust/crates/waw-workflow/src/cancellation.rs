//! Cooperative cancellation for workflow runs.
//!
//! The Node side cancels a run through an `AbortSignal`; the skeleton keeps
//! the same shape as a cloneable flag. Every node receives a clone, so a run
//! can be cancelled from the runner (pre-cancelled run) or from inside a node
//! (a node that observes an upstream condition and stops the graph).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// Cloneable cancellation flag shared by a graph run and every node in it.
#[derive(Clone, Debug, Default)]
pub struct CancellationToken {
    cancelled: Arc<AtomicBool>,
}

impl CancellationToken {
    /// Create a token that starts in the running (not cancelled) state.
    pub fn new() -> Self {
        Self::default()
    }

    /// Mark the run as cancelled. Idempotent and visible to every clone.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
    }

    /// Whether the run has been cancelled.
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

#[cfg(test)]
mod tests {
    use super::CancellationToken;

    #[test]
    fn cancellation_is_visible_to_clones() {
        let token = CancellationToken::new();
        let clone = token.clone();
        assert!(!clone.is_cancelled());
        token.cancel();
        assert!(clone.is_cancelled());
    }
}
