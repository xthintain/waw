//! Workspace-derived runtime metadata carried by reconnect (`memory_sync`).
//!
//! Mirrors the `SessionRuntimeMeta` and `RemoteConnectionStatus` parts of
//! `packages/shared-types/src/workspace.ts`; the REST DTOs for projects and
//! remote targets are not on the agent WS/SSE wire and stay out of Batch 1.

use serde::{Deserialize, Serialize};

use crate::llm::LlmReasoningEffort;

/// Remote transport state as displayed on the conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteConnectionStatus {
    Disconnected,
    Connecting,
    Online,
    Error,
}

/// Per-session model / git / workspace / context metadata for `sync`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRuntimeMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<LlmReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_reasoning_effort: Option<LlmReasoningEffort>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supported_reasoning_efforts: Option<Vec<LlmReasoningEffort>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_remote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_target_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_status: Option<RemoteConnectionStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub writable_roots: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threshold_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compressed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compressing: Option<bool>,
}
