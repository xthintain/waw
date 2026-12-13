//! HITL (human approval) and present-gallery wire shapes.
//!
//! Mirrors `packages/shared-types/src/hitl.ts`. These types are embedded in
//! [`crate::AgentStreamEvent::HumanInTheLoop`] and in
//! [`crate::CheckpointSummary`], so they are shared by the live stream and the
//! reconnect `memory_sync` snapshot.

use serde::{Deserialize, Serialize};

use crate::session::PlanHitlAction;

/// `hitl_response.response` values for shell / workspace / plan approvals.
pub const SHELL_HITL_APPROVE: &str = "approve";
pub const SHELL_HITL_DENY: &str = "deny";
pub const WORKSPACE_HITL_APPROVE: &str = SHELL_HITL_APPROVE;
pub const WORKSPACE_HITL_DENY: &str = SHELL_HITL_DENY;
pub const PLAN_HITL_APPROVE: &str = SHELL_HITL_APPROVE;
pub const PLAN_HITL_DENY: &str = SHELL_HITL_DENY;

/// Default plan-approval timeout; the server auto-approves when it expires.
pub const PLAN_HITL_TIMEOUT_MS: u64 = 30_000;

/// What a pending HITL prompt is asking for. Absent reads as `prompt`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HitlKind {
    Prompt,
    ShellApproval,
    WorkspaceSwitch,
    PlanApproval,
    Present,
}

/// One selectable answer for `ask_human`; `value` is what goes back on the wire.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitlOption {
    pub value: String,
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Kind of one gallery card.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresentItemKind {
    Image,
    File,
    Mermaid,
    Markdown,
    Text,
    Html,
}

/// How a gallery collects a response.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresentSelectMode {
    PickOne,
    PickMany,
    Confirm,
}

/// Gallery layout hint; the client may ignore it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresentLayout {
    Nine,
    Grid,
    List,
    Row,
    Custom,
}

/// Where a presented item came from (audit/checkpoint only, no bytes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresentOriginKind {
    Workspace,
    Https,
    DataUrl,
    Inline,
}

/// Provenance recorded for an item without persisting its content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentProvenance {
    pub origin: PresentOriginKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rel_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// One gallery card. Only the fields relevant to `kind` are populated.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentItem {
    pub id: String,
    pub kind: PresentItemKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mermaid: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provenance: Option<PresentProvenance>,
}

/// The `ui::present` gallery payload.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentHitl {
    pub mode: PresentSelectMode,
    pub allow_skip: bool,
    pub items: Vec<PresentItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout: Option<PresentLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
}

/// Shell-command approval context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitlShellContext {
    pub command: String,
    pub matched_rule: String,
}

/// Which workspace move an approval prompt proposes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceSwitchMode {
    MoveWorkspace,
    MoveSession,
    SetGlobal,
}

/// Workspace-switch approval context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitlWorkspaceContext {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<WorkspaceSwitchMode>,
    pub from: String,
    pub to: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_workspace_name: Option<String>,
}

/// Plan-tool approval context (`timeout_ms` defaults to 30s server-side).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitlPlanContext {
    pub action: PlanHitlAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub timeout_ms: u64,
}

/// A HITL prompt waiting for an answer; reused by checkpoints.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingHitl {
    pub call_id: String,
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<HitlKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<HitlOption>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<HitlShellContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<HitlWorkspaceContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan: Option<HitlPlanContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub present: Option<PresentHitl>,
}

/// Checkpoint status carried by `memory_sync`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckpointStatus {
    AwaitingHitl,
    Interrupted,
}

/// Resume-point summary sent on reconnect.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSummary {
    pub request_id: String,
    pub status: CheckpointStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_hitl: Option<PendingHitl>,
    pub updated_at: String,
}
