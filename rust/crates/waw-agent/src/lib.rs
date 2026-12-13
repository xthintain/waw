//! `waw-agent`: the shared Rust agent core.
//!
//! The crate owns the semantics both backends must agree on — the run loop,
//! per-session active-run ownership, the 50 ms stream coalescer, reconnect
//! snapshots, and HITL handoff — and nothing else. It has no HTTP/WS/stdio
//! server, no database, and no provider client; those arrive through the ports
//! in [`ports`] (PLAN.md §1.1). `waw-host` (TUI/desktop) and the future
//! agent-service wiring inject real adapters; tests inject deterministic fakes.
//!
//! # Layout
//!
//! - [`ports`] — `Llm`, `ToolExecutor`, `EventSink`, `SessionStore`,
//!   `Workspace`, `Clock`, and the `RunPorts` bundle.
//! - [`cancellation`] — one-way abort with a first-wins reason.
//! - [`phase`] — the run phase graph (diagnostic, invariant-checked).
//! - [`coalescer`] — `StreamTextCoalescer` (50 ms) + cross-kind flush order.
//! - [`stream_state`] — Node-parity UI block effects over the wire block types.
//! - [`active_run`] — `RunPipeline`, `ActiveRunHandle`, `RunRegistry`
//!   (synchronous CAS, userId-checked control plane, atomic sync snapshot).
//! - [`run_loop`] — `execute_run`.
//!
//! # Frozen behavior
//!
//! ## Reservation
//!
//! `RunRegistry::try_reserve` runs **before the first await** of
//! `execute_run`. The lock is a `std::sync::Mutex`, so a busy session yields
//! exactly one `run_started` (the winner's) and one `error` (the loser's,
//! carrying the winner's `requestId` and the frozen text
//! `该会话仍有后台运行中的任务，请等待结束或点中断后再发送`). Node's
//! `findActiveRun`-then-insert was check-then-act across awaits.
//!
//! The busy path intentionally emits only the error. Node additionally
//! re-sends the *existing* run's `run_started` and a `tool_call{session,
//! background:true}` to the rejected socket so the UI can restore its busy
//! state; that is transport restore, not core state. Adapters reproduce it
//! from `RunRegistry::active_run_for` + `ActiveRunHandle::attach_and_snapshot`.
//!
//! ## Ordering
//!
//! Streamed `token` / `thinking` deltas are coalesced for 50 ms. A `token`
//! flushes pending `thinking`, a `thinking` flushes pending `token`, and any
//! other event flushes both before it is emitted (SPEC.md A3). The run loop
//! drives the window through `Clock`, so the rule is deterministic; a real
//! host also runs a 50 ms ticker that calls `RunPipeline::flush_due`.
//!
//! ## Sync
//!
//! `ActiveRunHandle::attach_and_snapshot` swaps the delivery sink and reads the
//! committed text/blocks/pending prompt under one lock. Event application and
//! the sink send use that same lock, so a reconnect can never land between an
//! event's state effect and its delivery. Buffered text is already committed
//! and is therefore discarded on attach (Node does the same).
//!
//! # Explicit deviations from the Node implementation
//!
//! 1. **Cross-tenant control plane (security fix, A-15 / RT-11).** Node looks
//!    up `interrupt` by `requestId` and online `hitl_response` by `callId`
//!    without checking the caller's user id (an IDOR). Here both check
//!    `run.userId` / `hitl.userId` and reject with
//!    `active_run::ControlError::Forbidden` without mutating the target.
//! 2. **Busy rejection payload.** See "Reservation" above: core emits the
//!    error only; the restart/busy frames are an adapter concern.
//! 3. **Thinking block ids.** Generated as `thinking-<epoch_ms>-<seq>` instead
//!    of a UUID v4. This id is an internal UI block id, never a persistence or
//!    lookup key; determinism is worth more in a core crate.
//! 4. **Retract granularity.** Drop counts are computed in UTF-16 code units to
//!    match JS `String.length`; trimming never splits a scalar, so text outside
//!    the BMP can retract one scalar more than Node would.
//! 5. **Phase errors clear the reservation.** Node can leak an `ActiveRun` when
//!    a pre-stream lookup (workspace / template) throws outside its `try`;
//!    `RunGuard` releases the slot on every path.
//! 6. **Deferred Node features** (host policy or later phases, not silently
//!    dropped): approval-style HITL triggered by executor results, in-run
//!    hard-limit context compaction, stream resume for
//!    truncated/paused/broken/incomplete endings, plan/goal pursuit
//!    continuation, partial tool-JSON trimming, markdown normalization, and
//!    `present`-gallery HITL.
//! 7. **Failed runs report `run_ended{outcome:"done"}`.** This mirrors Node's
//!    `runOutcome` expression (only an abort yields `interrupted`) and keeps
//!    the separate `error` event as the failure signal.

pub mod action_queue;
pub mod active_run;
pub mod cancellation;
pub mod coalescer;
pub mod compaction;
pub mod phase;
pub mod ports;
pub mod run_loop;
pub mod stream_state;

mod sync;

pub use active_run::{
    ActiveRunHandle, ControlError, ReserveOutcome, ReserveRequest, RunPipeline, RunRegistry,
    SyncSnapshot,
};
pub use cancellation::Cancellation;
pub use coalescer::{RunTextCoalescer, StreamTextCoalescer, TextKind, TOKEN_COALESCE_MS};
pub use phase::RunPhase;
pub use ports::{
    iso8601_ms, BoxFuture, CheckpointStatus, Clock, EventSink, ExecutionRoots, Llm, LlmError,
    LlmEventStream, LlmRequest, LlmStreamItem, RunCheckpoint, RunPorts, SessionStore, StoreError,
    ToolCall, ToolCallContext, ToolError, ToolExecutor, Workspace, WorkspaceError,
};
pub use run_loop::{
    execute_run, RetryPolicy, RunCompletion, RunRequest, BUSY_SESSION_MESSAGE,
    DUPLICATE_CALL_ID_NOTICE, EMPTY_MESSAGES_MESSAGE, EMPTY_STREAM_MESSAGE, HITL_TOOL,
};

// The wire sentinels are part of this crate's contract surface; adapters that
// build or match the binding frame should not have to depend on the strings.
pub use waw_contracts::{SESSION_BINDING_CALL_ID, SESSION_BINDING_TOOL};
