//! Active-run ownership, event pipelining, and the control plane.
//!
//! # Reservation (CAS before the first await)
//!
//! [`RunRegistry::try_reserve`] is a plain synchronous function under a
//! `std::sync::Mutex`. The run loop calls it as the very first statement of
//! `execute_run`, before any `.await`, so two concurrent `run` frames cannot
//! both observe an empty slot: the second poll sees the first reservation and
//! is rejected with the frozen
//! [`crate::run_loop::BUSY_SESSION_MESSAGE`] text. Node's
//! `findActiveRun`-then-insert was a check-then-act across awaits.
//!
//! # Atomic attach-and-snapshot (`sync`)
//!
//! [`RunPipeline`] keeps the delivery sink, the committed transcript state, and
//! the coalescer buffers under one mutex. Event application and the sink send
//! happen under that lock, and [`ActiveRunHandle::attach_and_snapshot`] swaps
//! the sink and reads the snapshot under the same lock. Therefore a reconnect
//! either sees the state before an event (and that event then goes to the new
//! sink) or after it (the snapshot carries it), never in between, and never
//! loses an event. Buffered-but-unflushed text is already committed to the
//! snapshot, so attaching discards it — exactly like Node's
//! `run.tokenCoalescer?.discard()`.
//!
//! # Security deviation (A-15 / RT-11)
//!
//! Node looks `interrupt` up by `requestId` and online `hitl_response` by
//! `callId` **without comparing the caller's `userId`**, which is an IDOR: any
//! authenticated socket that learns an id can cancel another tenant's run or
//! answer its prompt. This crate verifies `run.userId` /
//! `hitl.userId` and returns [`ControlError::Forbidden`] without mutating the
//! target. This is an intentional, documented deviation (SPEC.md A9), not
//! byte-for-byte parity.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use waw_contracts::{
    ActiveRunSnapshot, AgentStreamEvent, InterruptedReason, PendingHitl, SessionAssistantBlock,
    SESSION_BINDING_TOOL,
};

use crate::cancellation::Cancellation;
use crate::coalescer::RunTextCoalescer;
use crate::phase::RunPhase;
use crate::ports::{iso8601_ms, EventSink};
use crate::stream_state;
use crate::sync::{lock, one_shot, OneShot, OneShotSender};

// ---------------------------------------------------------------------------
// Event pipeline
// ---------------------------------------------------------------------------

/// Reconnect snapshot read atomically with delivery attachment.
#[derive(Debug, Clone, PartialEq)]
pub struct SyncSnapshot {
    pub request_id: String,
    pub started_at: String,
    /// Non-empty committed answer text, matching Node's
    /// `partialUiText || partialAssistantText || undefined`.
    pub text: Option<String>,
    /// Non-empty content blocks (tool cards / thinking included).
    pub blocks: Option<Vec<SessionAssistantBlock>>,
    /// The prompt the run is currently blocked on, if any.
    pub pending_hitl: Option<PendingHitl>,
}

impl SyncSnapshot {
    /// Projects the snapshot into the wire type used by `memory_sync`.
    pub fn active_run(&self) -> ActiveRunSnapshot {
        ActiveRunSnapshot {
            request_id: self.request_id.clone(),
            started_at: Some(self.started_at.clone()),
            text: self.text.clone(),
            blocks: self.blocks.clone(),
        }
    }
}

/// Committed transcript state plus the delivery sink and the text coalescer.
///
/// Sink implementations must be non-blocking and must not call back into the
/// pipeline or the registry: `emit` runs while the state lock is held.
pub struct RunPipeline {
    inner: Mutex<PipelineInner>,
}

struct PipelineInner {
    delivery: Option<Arc<dyn EventSink>>,
    text: String,
    blocks: Vec<SessionAssistantBlock>,
    pending_hitl: Option<PendingHitl>,
    coalescer: RunTextCoalescer,
    thinking_seq: u64,
}

impl RunPipeline {
    pub fn new(delivery: Option<Arc<dyn EventSink>>) -> Self {
        Self::with_window(delivery, crate::coalescer::TOKEN_COALESCE_MS)
    }

    /// Test seam: a smaller window keeps date-free tests fast; production uses
    /// the 50 ms default.
    pub fn with_window(delivery: Option<Arc<dyn EventSink>>, window_ms: u64) -> Self {
        Self {
            inner: Mutex::new(PipelineInner {
                delivery,
                text: String::new(),
                blocks: Vec::new(),
                pending_hitl: None,
                coalescer: RunTextCoalescer::new(window_ms),
                thinking_seq: 0,
            }),
        }
    }

    /// Send a control event without touching the coalescers (Node
    /// `sendToDelivery`). Use [`Self::push`] for runner events.
    pub fn send(&self, event: AgentStreamEvent) {
        let inner = lock(&self.inner);
        inner.emit(event);
    }

    /// Send several control events as one atomic unit (the `run_started` +
    /// session-binding pair must not be split by a concurrent attach).
    pub fn send_all(&self, events: Vec<AgentStreamEvent>) {
        let inner = lock(&self.inner);
        inner.emit_all(events);
    }

    /// Apply a runner/stream event: commit its transcript effect, flush per the
    /// cross-kind ordering rules, then emit.
    pub fn push(&self, event: AgentStreamEvent, now_ms: u64) {
        let mut inner = lock(&self.inner);
        inner.flush_due(now_ms);
        match event {
            AgentStreamEvent::Token { text, request_id } => {
                inner.text.push_str(&text);
                stream_state::apply_token(&mut inner.blocks, &text, now_ms);
                let flushed = inner.coalescer.push_token(&text, &request_id, now_ms);
                inner.emit_all(flushed);
            }
            AgentStreamEvent::Thinking { text, request_id } => {
                let id = format!("thinking-{now_ms}-{}", inner.thinking_seq);
                inner.thinking_seq += 1;
                stream_state::apply_thinking(&mut inner.blocks, &id, &text, now_ms);
                let flushed = inner.coalescer.push_thinking(&text, &request_id, now_ms);
                inner.emit_all(flushed);
            }
            AgentStreamEvent::ToolCall {
                tool,
                args,
                call_id,
                request_id,
            } => {
                if tool != SESSION_BINDING_TOOL {
                    stream_state::apply_tool_call(
                        &mut inner.blocks,
                        &call_id,
                        &tool,
                        &args,
                        now_ms,
                    );
                }
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(AgentStreamEvent::ToolCall {
                    tool,
                    args,
                    call_id,
                    request_id,
                });
            }
            AgentStreamEvent::ToolResult {
                call_id,
                result,
                request_id,
            } => {
                stream_state::apply_tool_result(&mut inner.blocks, &call_id, &result, now_ms);
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(AgentStreamEvent::ToolResult {
                    call_id,
                    result,
                    request_id,
                });
            }
            AgentStreamEvent::Retract {
                request_id,
                session_id,
                drop_text_chars,
                drop_thinking_chars,
            } => {
                // Flush first: the client must receive the text the failed
                // attempt already produced, then be told to drop it (Node
                // forwards the retract after flushing both coalescers).
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                let drop_text = drop_text_chars.unwrap_or(0);
                if drop_text > 0 {
                    let length = stream_state::utf16_len(&inner.text) as u64;
                    inner.text = if drop_text >= length {
                        String::new()
                    } else {
                        stream_state::truncate_utf16(&inner.text, length - drop_text)
                    };
                }
                stream_state::apply_retract(
                    &mut inner.blocks,
                    drop_text,
                    drop_thinking_chars.unwrap_or(0),
                );
                inner.emit(AgentStreamEvent::Retract {
                    request_id,
                    session_id,
                    drop_text_chars,
                    drop_thinking_chars,
                });
            }
            AgentStreamEvent::HumanInTheLoop { .. } => {
                inner.pending_hitl = pending_hitl_from_event(&event);
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(event);
            }
            AgentStreamEvent::HitlResolved { ref call_id, .. } => {
                if inner
                    .pending_hitl
                    .as_ref()
                    .is_some_and(|pending| pending.call_id == *call_id)
                {
                    inner.pending_hitl = None;
                }
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(event);
            }
            AgentStreamEvent::Done { .. }
            | AgentStreamEvent::Error { .. }
            | AgentStreamEvent::Interrupted { .. } => {
                stream_state::finalize_blocks(&mut inner.blocks, now_ms);
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(event);
            }
            other => {
                let flushed = inner.coalescer.flush_all();
                inner.emit_all(flushed);
                inner.emit(other);
            }
        }
    }

    /// Emit every buffer whose 50 ms window has elapsed.
    pub fn flush_due(&self, now_ms: u64) {
        let mut inner = lock(&self.inner);
        inner.flush_due(now_ms);
    }

    /// Atomic attach + snapshot. Discards buffered text because it is already
    /// part of the snapshot (Node `attachRunDelivery` does the same).
    pub fn attach_and_snapshot(
        &self,
        delivery: Arc<dyn EventSink>,
        request_id: &str,
        started_at: &str,
    ) -> SyncSnapshot {
        let mut inner = lock(&self.inner);
        inner.coalescer.discard();
        inner.delivery = Some(delivery);
        inner.snapshot(request_id, started_at)
    }

    /// Read a snapshot without attaching (diagnostics / tests).
    pub fn snapshot(&self, request_id: &str, started_at: &str) -> SyncSnapshot {
        let inner = lock(&self.inner);
        inner.snapshot(request_id, started_at)
    }

    pub fn pending_hitl(&self) -> Option<PendingHitl> {
        lock(&self.inner).pending_hitl.clone()
    }
}

impl PipelineInner {
    fn flush_due(&mut self, now_ms: u64) {
        let events = self.coalescer.flush_due(now_ms);
        self.emit_all(events);
    }

    fn emit(&self, event: AgentStreamEvent) {
        if let Some(delivery) = &self.delivery {
            delivery.emit(event);
        }
    }

    fn emit_all(&self, events: Vec<AgentStreamEvent>) {
        for event in events {
            self.emit(event);
        }
    }

    fn snapshot(&self, request_id: &str, started_at: &str) -> SyncSnapshot {
        SyncSnapshot {
            request_id: request_id.to_string(),
            started_at: started_at.to_string(),
            text: (!self.text.is_empty()).then(|| self.text.clone()),
            blocks: (!self.blocks.is_empty()).then(|| self.blocks.clone()),
            pending_hitl: self.pending_hitl.clone(),
        }
    }
}

fn pending_hitl_from_event(event: &AgentStreamEvent) -> Option<PendingHitl> {
    let AgentStreamEvent::HumanInTheLoop {
        prompt,
        call_id,
        session_id,
        kind,
        options,
        present,
        shell,
        workspace,
        plan,
        ..
    } = event
    else {
        return None;
    };
    Some(PendingHitl {
        call_id: call_id.clone(),
        prompt: prompt.clone(),
        session_id: session_id.clone(),
        kind: *kind,
        options: options.clone(),
        shell: shell.clone(),
        workspace: workspace.clone(),
        plan: plan.clone(),
        present: present.clone(),
    })
}

// ---------------------------------------------------------------------------
// Active run
// ---------------------------------------------------------------------------

/// One reserved run. Cloned as `Arc` through the registry.
pub struct ActiveRunHandle {
    request_id: String,
    user_id: String,
    session_id: String,
    started_at_ms: u64,
    phase: Mutex<RunPhase>,
    cancel: Cancellation,
    pipeline: RunPipeline,
}

impl ActiveRunHandle {
    fn new(request: ReserveRequest) -> Self {
        Self {
            request_id: request.request_id,
            user_id: request.user_id,
            session_id: request.session_id,
            started_at_ms: request.started_at_ms,
            phase: Mutex::new(RunPhase::Reserved),
            cancel: Cancellation::new(),
            pipeline: RunPipeline::new(request.delivery),
        }
    }

    pub fn request_id(&self) -> &str {
        &self.request_id
    }

    pub fn user_id(&self) -> &str {
        &self.user_id
    }

    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn started_at_ms(&self) -> u64 {
        self.started_at_ms
    }

    pub fn started_at_iso(&self) -> String {
        iso8601_ms(self.started_at_ms)
    }

    pub fn cancel(&self) -> &Cancellation {
        &self.cancel
    }

    pub fn pipeline(&self) -> &RunPipeline {
        &self.pipeline
    }

    pub fn phase(&self) -> RunPhase {
        *lock(&self.phase)
    }

    /// Advance the phase if the transition is legal. Returns `false` for an
    /// illegal move; the run loop treats that as a debug invariant failure.
    pub fn enter_phase(&self, next: RunPhase) -> bool {
        let mut phase = lock(&self.phase);
        if !phase.can_transition_to(next) {
            return false;
        }
        *phase = next;
        true
    }

    /// Atomically swap delivery and read the reconnect snapshot.
    pub fn attach_and_snapshot(&self, delivery: Arc<dyn EventSink>) -> SyncSnapshot {
        self.pipeline.attach_and_snapshot(
            delivery,
            &self.request_id,
            &iso8601_ms(self.started_at_ms),
        )
    }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/// One `try_reserve` input.
pub struct ReserveRequest {
    pub request_id: String,
    pub user_id: String,
    pub session_id: String,
    pub started_at_ms: u64,
    pub delivery: Option<Arc<dyn EventSink>>,
}

/// Result of the synchronous compare-and-set.
pub enum ReserveOutcome {
    Reserved(Arc<ActiveRunHandle>),
    /// Another run already owns this `(userId, sessionId)`.
    Busy(Arc<ActiveRunHandle>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ControlError {
    /// Caller is not the run/HITL owner. The target is left untouched.
    Forbidden,
    /// No such live run or pending prompt (already finished / never existed).
    NotFound,
}

struct HitlEntry {
    user_id: String,
    request_id: String,
    sender: OneShotSender<String>,
}

#[derive(Default)]
struct RegistryState {
    runs: HashMap<String, Arc<ActiveRunHandle>>,
    sessions: HashMap<(String, String), String>,
    hitl: HashMap<String, HitlEntry>,
}

/// In-process authority for "who owns this session right now".
#[derive(Default)]
pub struct RunRegistry {
    state: Mutex<RegistryState>,
}

impl RunRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Synchronous compare-and-set. Must be called before the run loop's first
    /// await; see the module docs.
    pub fn try_reserve(&self, request: ReserveRequest) -> ReserveOutcome {
        let mut state = lock(&self.state);
        if let Some(existing) = state.runs.get(&request.request_id) {
            return ReserveOutcome::Busy(Arc::clone(existing));
        }
        let key = (request.user_id.clone(), request.session_id.clone());
        if let Some(active_id) = state.sessions.get(&key) {
            if let Some(active) = state.runs.get(active_id) {
                return ReserveOutcome::Busy(Arc::clone(active));
            }
            state.sessions.remove(&key);
        }
        let handle = Arc::new(ActiveRunHandle::new(request));
        state.sessions.insert(key, handle.request_id().to_string());
        state
            .runs
            .insert(handle.request_id().to_string(), Arc::clone(&handle));
        ReserveOutcome::Reserved(handle)
    }

    /// Stop the owner's run. Verifies `run.userId`; a cross-user request is
    /// rejected without touching the run (explicit security deviation).
    ///
    /// Pending HITL is answered with `""` so the waiter wakes, mirroring Node
    /// (`resolve('')` + the resolver's own `hitl_resolved` notification).
    pub fn interrupt(&self, user_id: &str, request_id: &str) -> Result<(), ControlError> {
        let handle = {
            let state = lock(&self.state);
            let Some(handle) = state.runs.get(request_id) else {
                return Err(ControlError::NotFound);
            };
            if handle.user_id() != user_id {
                return Err(ControlError::Forbidden);
            }
            Arc::clone(handle)
        };
        handle.cancel().cancel(InterruptedReason::UserInterrupt);
        let senders = {
            let mut state = lock(&self.state);
            let mut senders = Vec::new();
            state.hitl.retain(|_, entry| {
                if entry.request_id == request_id {
                    senders.push(entry.sender.clone());
                    false
                } else {
                    true
                }
            });
            senders
        };
        for sender in senders {
            sender.send(String::new());
        }
        Ok(())
    }

    /// Answer a live HITL prompt. Verifies `hitl.userId`; a cross-user attempt
    /// leaves the prompt pending for its owner and returns `Forbidden`.
    pub fn respond_hitl(
        &self,
        user_id: &str,
        call_id: &str,
        response: String,
    ) -> Result<(), ControlError> {
        let entry = {
            let mut state = lock(&self.state);
            let Some(entry) = state.hitl.remove(call_id) else {
                return Err(ControlError::NotFound);
            };
            if entry.user_id != user_id {
                state.hitl.insert(call_id.to_string(), entry);
                return Err(ControlError::Forbidden);
            }
            entry
        };
        entry.sender.send(response);
        Ok(())
    }

    /// Register the wakeup for one prompt. The run loop owns the receiver.
    pub(crate) fn register_hitl(&self, handle: &ActiveRunHandle, call_id: &str) -> OneShot<String> {
        let (sender, receiver) = one_shot();
        let entry = HitlEntry {
            user_id: handle.user_id().to_string(),
            request_id: handle.request_id().to_string(),
            sender,
        };
        lock(&self.state).hitl.insert(call_id.to_string(), entry);
        receiver
    }

    pub fn get(&self, request_id: &str) -> Option<Arc<ActiveRunHandle>> {
        lock(&self.state).runs.get(request_id).cloned()
    }

    /// The live run for a session, used by `sync` when no requestId is known.
    pub fn active_run_for(&self, user_id: &str, session_id: &str) -> Option<Arc<ActiveRunHandle>> {
        let state = lock(&self.state);
        let key = (user_id.to_string(), session_id.to_string());
        let request_id = state.sessions.get(&key)?;
        state.runs.get(request_id).cloned()
    }

    pub fn active_run_count(&self) -> usize {
        lock(&self.state).runs.len()
    }

    /// Remove the reservation if it is still this exact run.
    pub(crate) fn finish(&self, handle: &Arc<ActiveRunHandle>) {
        let mut state = lock(&self.state);
        let request_id = handle.request_id();
        let is_current = state
            .runs
            .get(request_id)
            .is_some_and(|existing| Arc::ptr_eq(existing, handle));
        if is_current {
            state.runs.remove(request_id);
            let key = (
                handle.user_id().to_string(),
                handle.session_id().to_string(),
            );
            if state.sessions.get(&key).map(String::as_str) == Some(request_id) {
                state.sessions.remove(&key);
            }
        }
        state.hitl.retain(|_, entry| entry.request_id != request_id);
    }
}

/// RAII reservation owner used by `execute_run`: every return path (including
/// panic unwinding) releases the slot and the pending prompts.
pub(crate) struct RunGuard {
    registry: Arc<RunRegistry>,
    handle: Arc<ActiveRunHandle>,
}

impl RunGuard {
    pub(crate) fn new(registry: Arc<RunRegistry>, handle: Arc<ActiveRunHandle>) -> Self {
        Self { registry, handle }
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.registry.finish(&self.handle);
    }
}
