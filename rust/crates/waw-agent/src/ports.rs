//! Ports the agent core depends on.
//!
//! The core never opens a socket, reads a database, or builds a provider
//! client: `waw-host`, `waw-gateway`, and the eventual agent-service wiring
//! inject real implementations, while tests inject deterministic fakes
//! (PLAN.md §1.1). Everything here is runtime-agnostic; futures are boxed
//! (`BoxFuture`) so the ports stay object-safe and can be stored as
//! `Arc<dyn ...>`.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use futures_core::Stream;
use serde_json::Value;
use waw_contracts::{
    AgentStreamEvent, CallToolResult, LlmMessage, LlmReasoningEffort, PendingHitl, ToolDefinition,
};

use crate::cancellation::Cancellation;

/// A boxed future used by every async port method.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The stream a provider adapter produces for one model request.
pub type LlmEventStream =
    Pin<Box<dyn Stream<Item = Result<LlmStreamItem, LlmError>> + Send + 'static>>;

// ---------------------------------------------------------------------------
// LLM
// ---------------------------------------------------------------------------

/// One model request. The adapter owns provider-specific wire translation and
/// system-prompt assembly; the core only supplies the conversation snapshot.
#[derive(Debug, Clone)]
pub struct LlmRequest {
    pub request_id: String,
    pub session_id: String,
    pub user_id: String,
    /// Hub model id, when one is selected.
    pub model: Option<String>,
    pub reasoning_effort: Option<LlmReasoningEffort>,
    pub messages: Vec<LlmMessage>,
    pub tools: Vec<ToolDefinition>,
    pub system_prompt: Option<String>,
}

/// Incremental output of one model turn.
#[derive(Debug, Clone, PartialEq)]
pub enum LlmStreamItem {
    Text(String),
    Thinking(String),
    ToolCall {
        tool: String,
        call_id: String,
        args: Value,
    },
    /// The wire's own terminator. `stop_reason` / `end` are forwarded on
    /// `done.reason` exactly like the Node runner does.
    Finish {
        stop_reason: Option<String>,
        end: Option<String>,
    },
}

/// A model failure. `retryable` is decided by the provider adapter (the Node
/// `isRetryableLlmError` classifier lives in `@waw/llm-compat`); the core only
/// spends the retry budget when the adapter says the error is worth retrying.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LlmError {
    pub message: String,
    pub retryable: bool,
}

impl LlmError {
    pub fn retryable(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: true,
        }
    }

    pub fn permanent(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
        }
    }
}

/// Streaming model port.
pub trait Llm: Send + Sync {
    fn stream(
        &self,
        request: LlmRequest,
        cancel: Cancellation,
    ) -> BoxFuture<'static, Result<LlmEventStream, LlmError>>;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/// Per-call execution context. Paths come from the [`Workspace`] port; approval,
/// blacklist, and path policy stay in the host policy layer (PLAN.md §1.1),
/// not in this struct.
#[derive(Debug, Clone, Default)]
pub struct ToolCallContext {
    pub user_id: String,
    pub session_id: String,
    pub request_id: String,
    pub primary_root: Option<String>,
    pub writable_roots: Vec<String>,
    pub remote_target_id: Option<String>,
    pub remote_workspace_root: Option<String>,
}

/// One tool invocation produced by the model.
#[derive(Debug, Clone)]
pub struct ToolCall {
    pub call_id: String,
    pub tool: String,
    pub args: Value,
    pub context: ToolCallContext,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolError {
    pub message: String,
}

impl ToolError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// Tool execution port. `definitions` is the advertisement surface for the
/// next model request; `call` executes one tool and must honour `cancel`.
pub trait ToolExecutor: Send + Sync {
    fn definitions(&self) -> Vec<ToolDefinition>;
    fn call(
        &self,
        call: ToolCall,
        cancel: Cancellation,
    ) -> BoxFuture<'static, Result<CallToolResult, ToolError>>;
}

// ---------------------------------------------------------------------------
// Event delivery
// ---------------------------------------------------------------------------

/// Where run events go. `emit` must not block and must not re-enter the
/// registry or the run pipeline: the core calls it while holding the run's
/// state lock, which is what makes `sync` attach-and-snapshot atomic.
pub trait EventSink: Send + Sync {
    fn emit(&self, event: AgentStreamEvent);
}

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

/// Internal checkpoint lifecycle. `Running` and `Failed` are not wire values;
/// they exist so a resumed run can be distinguished from an awaiting one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckpointStatus {
    Running,
    AwaitingHitl,
    Interrupted,
    Failed,
}

/// Durable run checkpoint written through [`SessionStore`].
#[derive(Debug, Clone)]
pub struct RunCheckpoint {
    pub request_id: String,
    pub session_id: String,
    pub user_id: String,
    pub status: CheckpointStatus,
    pub messages: Vec<LlmMessage>,
    /// Assistant text streamed before an interrupt but not yet part of
    /// `messages`; resume reattaches it (Node `partialAssistantText`).
    pub partial_assistant_text: Option<String>,
    pub pending_hitl: Option<PendingHitl>,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreError {
    pub message: String,
}

impl StoreError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// Durable session state. Checkpoint / message write failures are logged by the
/// adapter and treated as non-fatal by the core: a lost checkpoint must not
/// kill an otherwise healthy stream (the Node in-memory store never fails).
pub trait SessionStore: Send + Sync {
    fn save_messages(
        &self,
        user_id: String,
        session_id: String,
        messages: Vec<LlmMessage>,
    ) -> BoxFuture<'static, Result<(), StoreError>>;

    fn save_checkpoint(
        &self,
        checkpoint: RunCheckpoint,
    ) -> BoxFuture<'static, Result<(), StoreError>>;
}

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

/// Execution roots resolved for one session before tools run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecutionRoots {
    pub primary_root: Option<String>,
    pub writable_roots: Vec<String>,
    pub remote_target_id: Option<String>,
    pub remote_workspace_root: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceError {
    pub message: String,
}

impl WorkspaceError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// Workspace port: resolves where this session's tools execute.
pub trait Workspace: Send + Sync {
    fn resolve(
        &self,
        user_id: String,
        session_id: String,
    ) -> BoxFuture<'static, Result<ExecutionRoots, WorkspaceError>>;
}

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/// Time source. `now_ms` also feeds the 50 ms coalescer window; `sleep` backs
/// the inter-retry delay and must wake early when `cancel` fires.
pub trait Clock: Send + Sync {
    fn now_ms(&self) -> u64;
    fn sleep(&self, delay_ms: u64, cancel: Cancellation) -> BoxFuture<'static, ()>;
}

/// Format epoch milliseconds exactly like the existing wire timestamps:
/// UTC RFC-3339 with milliseconds and `Z`.
pub fn iso8601_ms(epoch_ms: u64) -> String {
    let millis = i64::try_from(epoch_ms).unwrap_or(i64::MAX);
    match chrono::DateTime::<chrono::Utc>::from_timestamp_millis(millis) {
        Some(datetime) => datetime.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        None => "1970-01-01T00:00:00.000Z".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Bundle
// ---------------------------------------------------------------------------

/// The full dependency set for one run loop, cloned per run.
#[derive(Clone)]
pub struct RunPorts {
    pub llm: Arc<dyn Llm>,
    pub tools: Arc<dyn ToolExecutor>,
    pub sessions: Arc<dyn SessionStore>,
    pub workspace: Arc<dyn Workspace>,
    pub clock: Arc<dyn Clock>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_are_rfc3339_with_millis_and_z() {
        assert_eq!(iso8601_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso8601_ms(1_700_000_000_123), "2023-11-14T22:13:20.123Z");
    }
}
