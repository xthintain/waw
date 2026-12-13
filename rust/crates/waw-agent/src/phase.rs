//! Run phase machine.
//!
//! The phase is diagnostic state (visible through
//! [`crate::active_run::ActiveRunHandle::phase`]) and a guardrail for the run
//! loop: an illegal transition is a programming error, not a runtime branch.
//! The graph is deliberately small — the substantive state (streaming text,
//! blocks, pending HITL) lives in the run pipeline.

/// Where a run is in its lifecycle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunPhase {
    /// Reserved but not yet started emitting.
    Reserved,
    /// Opening events sent; resolving workspace / initial messages.
    Preparing,
    /// Waiting on the model turn (including retries).
    Streaming,
    /// Executing a non-HITL tool call.
    ExecutingTool,
    /// Blocked on a human answer for the current `callId`.
    AwaitingHitl,
    /// Run loop finished; terminal events are being emitted.
    Finalizing,
    Done,
    Interrupted,
    Failed,
}

impl RunPhase {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Done | Self::Interrupted | Self::Failed)
    }

    /// Whether the run loop may move from `self` to `next`.
    ///
    /// `Finalizing` is reachable from every non-terminal phase because a
    /// failure or cancellation can cut the run at any await.
    pub fn can_transition_to(self, next: Self) -> bool {
        use RunPhase::{
            AwaitingHitl, Done, ExecutingTool, Failed, Finalizing, Interrupted, Preparing,
            Reserved, Streaming,
        };
        match self {
            Reserved => matches!(next, Preparing | Finalizing),
            Preparing => matches!(next, Streaming | Finalizing),
            Streaming => matches!(next, ExecutingTool | Finalizing),
            ExecutingTool => matches!(next, AwaitingHitl | Streaming | Finalizing),
            AwaitingHitl => matches!(next, ExecutingTool | Finalizing),
            Finalizing => matches!(next, Done | Interrupted | Failed),
            Done | Interrupted | Failed => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::RunPhase::*;

    #[test]
    fn the_happy_path_is_linear() {
        let path = [Reserved, Preparing, Streaming, ExecutingTool, Streaming];
        for pair in path.windows(2) {
            assert!(
                pair[0].can_transition_to(pair[1]),
                "{:?} -> {:?}",
                pair[0],
                pair[1]
            );
        }
        assert!(Streaming.can_transition_to(Finalizing));
        assert!(Finalizing.can_transition_to(Done));
        assert!(Done.is_terminal());
    }

    #[test]
    fn terminal_phases_are_sinks() {
        for terminal in [Done, Interrupted, Failed] {
            assert!(terminal.is_terminal());
            for next in [Reserved, Preparing, Streaming, Finalizing, Done] {
                assert!(!terminal.can_transition_to(next));
            }
        }
    }

    #[test]
    fn hitl_round_trip_is_allowed() {
        assert!(ExecutingTool.can_transition_to(AwaitingHitl));
        assert!(AwaitingHitl.can_transition_to(ExecutingTool));
        // A tool result goes back to the model for the next turn.
        assert!(ExecutingTool.can_transition_to(Streaming));
    }

    #[test]
    fn skipping_preparation_is_rejected() {
        assert!(!Reserved.can_transition_to(Streaming));
        assert!(!Preparing.can_transition_to(ExecutingTool));
        assert!(!Streaming.can_transition_to(Done));
        assert!(!Preparing.can_transition_to(Done));
    }
}
