//! WebSocket control messages (`AgentControlMessage`, client → server).
//!
//! Mirrors `packages/shared-types/src/agent-events.ts`. The dispatcher in
//! `services/agent-service/src/api/agent.gateway.ts` ignores a frame whose
//! `type` it does not know and keeps the socket alive; [`AgentControlMessage`]
//! encodes that with `#[serde(other)]`, so a future client message cannot take
//! down the connection.
//!
//! `interrupt.requestId` is required and may be `""` (the gateway emits empty
//! ids on pre-run errors). `hitl_response.callId` may be the `"session"`
//! sentinel; no validation belongs in the contract type.

use serde::{Deserialize, Serialize};

use crate::attachments::AttachmentRef;
use crate::llm::LlmReasoningEffort;
use crate::session::{PlanTodoStatus, PlanWeight, SessionPlanKind};

/// `/goal` control action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalControlAction {
    Set,
    Pause,
    Resume,
    Clear,
    Get,
    Confirm,
}

/// `/plan` control action.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlanControlAction {
    Create,
    Pause,
    Resume,
    Done,
    Get,
    Clear,
    UpdateTodo,
    DeleteTodo,
}

/// Client → server control frame. Internally tagged by `type`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
// Wire union: see `AgentStreamEvent`; the box would not change the JSON.
#[allow(clippy::large_enum_variant)]
pub enum AgentControlMessage {
    Run {
        agent_id: String,
        input: String,
        /// The line the user actually typed when `input` is a slash-command
        /// expansion; absent means "same as `input`".
        #[serde(default, skip_serializing_if = "Option::is_none")]
        display_text: Option<String>,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reasoning_effort: Option<LlmReasoningEffort>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachment_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<AttachmentRef>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        goal_objective: Option<String>,
    },
    Queue {
        session_id: String,
        /// Message inserted while a run is in flight.
        input: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachment_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<AttachmentRef>>,
    },
    Interrupt {
        request_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
    },
    HitlResponse {
        call_id: String,
        response: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachment_ids: Option<Vec<String>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        attachments: Option<Vec<AttachmentRef>>,
    },
    Sync {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
    },
    HistoryLoad {
        session_id: String,
        before_message_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        limit: Option<u32>,
    },
    Resume {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reasoning_effort: Option<LlmReasoningEffort>,
    },
    GoalControl {
        session_id: String,
        action: GoalControlAction,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        objective: Option<String>,
    },
    PlanControl {
        session_id: String,
        action: PlanControlAction,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        objective: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<SessionPlanKind>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        weight: Option<PlanWeight>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        todo_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        todo_title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        todo_status: Option<PlanTodoStatus>,
    },
    Regenerate {
        agent_id: String,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        model_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reasoning_effort: Option<LlmReasoningEffort>,
    },
    /// Any `type` this build does not know. The frame is discarded, not failed.
    #[serde(other)]
    Unknown,
}
