//! WebSocket stream events (`AgentStreamEvent`, server → client).
//!
//! Mirrors `packages/shared-types/src/agent-events.ts` variant for variant,
//! including the optional fields the UI keys off (the 50 ms coalescer runs in
//! the agent core / TUI EventHub, not in the gateway). `requestId` is a required
//! string everywhere the TS type requires one; it is legitimately `""` on
//! errors emitted before a run exists.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::hitl::{
    CheckpointSummary, HitlKind, HitlOption, HitlPlanContext, HitlShellContext,
    HitlWorkspaceContext, PresentHitl,
};
use crate::session::{SessionAssistantBlock, SessionGoal, SessionMessage, SessionPlan};
use crate::tools::CallToolResult;
use crate::workspace::SessionRuntimeMeta;

/// Why the server stopped a run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InterruptedReason {
    UserInterrupt,
    Disconnect,
    ClientAbort,
    Regenerate,
}

/// What refreshed the context meter.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ContextStatsReason {
    #[serde(rename = "threshold")]
    Threshold,
    #[serde(rename = "hard-limit")]
    HardLimit,
}

/// Terminal outcome broadcast by `run_ended`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    Done,
    Interrupted,
}

/// Workflow run status pushed to the conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkflowRunStatus {
    Queued,
    Running,
    Completed,
    Failed,
    Cancelled,
}

/// Half-streamed state of a run that is still active during reconnect.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRunSnapshot {
    pub request_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<SessionAssistantBlock>>,
}

/// Server → client event. Internally tagged by `type`; field names are camelCase
/// exactly as the TS union declares them.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
// The enum is a wire union, not a memory-resident hot path; boxing one variant
// would split the shapes without changing any JSON.
#[allow(clippy::large_enum_variant)]
pub enum AgentStreamEvent {
    Token {
        text: String,
        request_id: String,
    },
    Thinking {
        text: String,
        request_id: String,
    },
    ToolCall {
        tool: String,
        args: Value,
        call_id: String,
        request_id: String,
    },
    ToolResult {
        call_id: String,
        result: CallToolResult,
        request_id: String,
    },
    HumanInTheLoop {
        prompt: String,
        call_id: String,
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<HitlKind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        options: Option<Vec<HitlOption>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        present: Option<PresentHitl>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shell: Option<HitlShellContext>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace: Option<HitlWorkspaceContext>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan: Option<HitlPlanContext>,
    },
    HitlResolved {
        call_id: String,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    Done {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    Error {
        message: String,
        request_id: String,
    },
    Interrupted {
        request_id: String,
        session_id: String,
        reason: InterruptedReason,
    },
    Notice {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        message: String,
    },
    Retract {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        drop_text_chars: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        drop_thinking_chars: Option<u64>,
    },
    MemorySync {
        session_id: String,
        messages: Vec<SessionMessage>,
        /// Required and nullable: `null` means "no checkpoint".
        checkpoint: Option<CheckpointSummary>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_meta: Option<SessionRuntimeMeta>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        goal: Option<SessionGoal>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        plan: Option<SessionPlan>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        has_more_older: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total_count: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        active_run: Option<ActiveRunSnapshot>,
    },
    HistoryPage {
        session_id: String,
        messages: Vec<SessionMessage>,
        has_more_older: bool,
        before_message_id: String,
    },
    GoalUpdated {
        session_id: String,
        /// Required and nullable: `null` clears the goal.
        goal: Option<SessionGoal>,
    },
    PlanUpdated {
        session_id: String,
        /// Required and nullable: `null` clears the plan.
        plan: Option<SessionPlan>,
    },
    GoalIteration {
        request_id: String,
        iteration: u32,
    },
    RunStarted {
        request_id: String,
        started_at: String,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit_tokens: Option<u64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        threshold_tokens: Option<u64>,
    },
    ContextStats {
        request_id: String,
        session_id: String,
        used_tokens: u64,
        limit_tokens: u64,
        threshold_tokens: u64,
        compressed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        compressing: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        blocking: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<ContextStatsReason>,
    },
    RunTiming {
        request_id: String,
        elapsed_ms: u64,
        ended_at: String,
    },
    RunEnded {
        session_id: String,
        request_id: String,
        outcome: RunOutcome,
    },
    Queued {
        session_id: String,
        seq: u64,
        text: String,
    },
    PluginsUpdated {
        /// Trigger timestamp in epoch milliseconds.
        ts: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<String>,
    },
    SessionUpdated {
        session_id: String,
        title: String,
    },
    WorkflowRunUpdated {
        session_id: String,
        run_id: String,
        status: WorkflowRunStatus,
    },
}
