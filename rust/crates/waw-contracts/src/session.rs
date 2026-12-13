//! Session messages, plans, and goals.
//!
//! Mirrors `packages/shared-types/src/session.ts`. These are UI-facing records
//! (decoupled from LLM messages): `memory_sync` / `history_page` carry them and
//! the host persists them as JSONL.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::attachments::AttachmentRef;
use crate::llm::LlmReasoningEffort;
use crate::tools::CallToolResult;

/// Plan-tool HITL action (`hitl.ts` re-uses this enum).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanHitlAction {
    Create,
    UpdateTodo,
    DeleteTodo,
    Clear,
}

/// Persisted tool-call status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionToolRunStatus {
    Running,
    Success,
    Error,
}

/// Snapshot of one tool execution inside a persisted assistant message.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionToolRun {
    pub call_id: String,
    pub tool: String,
    pub args: Value,
    pub status: SessionToolRunStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<CallToolResult>,
    pub started_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub finished_at: Option<i64>,
    /// Wire slimming only: the result body was truncated for sync/history
    /// delivery; the persisted record is still authoritative.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
}

/// Thinking block status while streaming.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThinkingStatus {
    Streaming,
    Done,
}

/// Ordered content block of an assistant message.
///
/// The standalone `SessionThinkingBlock` interface in TypeScript is represented
/// here as the `Thinking` variant so the discriminant is enforced by serde.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum SessionAssistantBlock {
    Text {
        text: String,
    },
    Tool {
        run: SessionToolRun,
    },
    Thinking {
        id: String,
        text: String,
        status: ThinkingStatus,
        started_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        finished_at: Option<i64>,
    },
}

/// Who authored a persisted session message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionMessageRole {
    User,
    Assistant,
    System,
}

/// One UI-facing message stored in the session history.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionMessage {
    pub id: String,
    pub role: SessionMessageRole,
    pub text: String,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<AttachmentRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<SessionAssistantBlock>>,
}

/// One in-memory `/loop` schedule entry. Not persisted across restarts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSchedule {
    pub id: String,
    pub session_id: String,
    pub task: String,
    pub run_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interval_ms: Option<u64>,
    pub created_at: String,
}

/// `/goal` lifecycle status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionGoalStatus {
    Clarifying,
    AwaitingConfirm,
    Active,
    Paused,
    Interrupted,
    Complete,
    Cleared,
}

/// Why an active goal stopped being pursued.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionGoalPauseReason {
    User,
    Interrupt,
    Disconnect,
    MaxIterations,
}

/// Server-side pursuit phase (not shown as long-form UI copy).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionGoalPursuitPhase {
    Clarify,
    Audit,
    Continue,
}

/// Persisted `/goal` state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGoal {
    pub objective: String,
    pub status: SessionGoalStatus,
    pub started_at: String,
    pub updated_at: String,
    pub tokens_used: u64,
    pub time_used_seconds: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_budget: Option<u64>,
    pub iteration_count: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clarified_objective: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_reason: Option<SessionGoalPauseReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pursuit_phase: Option<SessionGoalPursuitPhase>,
}

/// Plan workflow family.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionPlanKind {
    Project,
    Feature,
    Problem,
}

/// Plan lifecycle status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionPlanStatus {
    Active,
    Paused,
    Done,
    Cleared,
}

/// Plan depth; absent reads as `standard`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanWeight {
    Quick,
    Standard,
    Deep,
}

/// Todo status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanTodoStatus {
    Pending,
    InProgress,
    Completed,
    Skipped,
}

/// Fixed plan stage order is `locate` → `implement` → `verify`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanStage {
    Locate,
    Implement,
    Verify,
}

/// Executable item vs. a grouping node whose status is derived.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanTodoKind {
    Task,
    Group,
}

/// One ordered plan todo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanTodoItem {
    pub id: String,
    pub order: u64,
    pub title: String,
    pub must_complete: bool,
    pub status: PlanTodoStatus,
    pub scaffold_step: String,
    pub detail_anchor: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<PlanStage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<PlanTodoKind>,
}

/// Plan index stored in `.waw/plans/<id>` and mirrored over `plan_updated`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPlan {
    pub id: String,
    pub session_id: String,
    pub kind: SessionPlanKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<PlanWeight>,
    pub title: String,
    pub objective: String,
    pub status: SessionPlanStatus,
    pub todos: Vec<PlanTodoItem>,
    pub plan_dir: String,
    pub created_at: String,
    pub updated_at: String,
}

/// A chat session record (list/detail responses).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub user_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<LlmReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_remote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bound_workflow_template_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
}
