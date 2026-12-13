//! Run cancellation shared by the run loop and the control plane.
//!
//! Mirrors the Node `AbortController` + `ActiveRun.reason` pair: aborting is
//! one-way and the first reason wins. `Llm` / `ToolExecutor` implementations
//! receive a clone and are responsible for aborting their in-flight I/O; the
//! run loop re-checks the flag at every await boundary so a cancelled run can
//! never emit work that started before the abort.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use waw_contracts::InterruptedReason;

use crate::sync::lock;

#[derive(Clone, Default)]
pub struct Cancellation {
    inner: Arc<CancelInner>,
}

#[derive(Default)]
struct CancelInner {
    cancelled: AtomicBool,
    reason: Mutex<Option<InterruptedReason>>,
}

impl Cancellation {
    pub fn new() -> Self {
        Self::default()
    }

    /// Abort the run. The first call fixes the reason; later calls are no-ops.
    pub fn cancel(&self, reason: InterruptedReason) {
        {
            let mut current = lock(&self.inner.reason);
            if current.is_none() {
                *current = Some(reason);
            }
        }
        // Store the flag after the reason so a reader that observes
        // `is_cancelled()` also observes `reason()`.
        self.inner.cancelled.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::SeqCst)
    }

    /// Why the run was aborted, if it was. Defaults to none (the Node
    /// `ActiveRun.reason` starts as `client_abort`; the run loop applies that
    /// default, not this type).
    pub fn reason(&self) -> Option<InterruptedReason> {
        *lock(&self.inner.reason)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_reason_wins_and_abort_is_one_way() {
        let cancellation = Cancellation::new();
        assert!(!cancellation.is_cancelled());
        assert_eq!(cancellation.reason(), None);

        cancellation.cancel(InterruptedReason::UserInterrupt);
        cancellation.cancel(InterruptedReason::Disconnect);

        assert!(cancellation.is_cancelled());
        assert_eq!(
            cancellation.reason(),
            Some(InterruptedReason::UserInterrupt)
        );
    }

    #[test]
    fn clones_share_the_flag() {
        let cancellation = Cancellation::new();
        let clone = cancellation.clone();
        clone.cancel(InterruptedReason::Regenerate);
        assert!(cancellation.is_cancelled());
        assert_eq!(cancellation.reason(), Some(InterruptedReason::Regenerate));
    }
}
