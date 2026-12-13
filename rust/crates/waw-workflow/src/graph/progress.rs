//! Workflow run progress snapshots.
//!
//! Mirrors `services/agent-service/src/workflow/runner/run-progress.ts`.
//! Snapshot objects keep the same JSON field names (`classType`,
//! `startedAt`, `endedAt`, `currentNodeId`, `progress.done/total`) so a Rust
//! runner can write the same `progress.json` later.

use serde::{Deserialize, Serialize};

use crate::clock::Clock;
use crate::graph::model::WorkflowPrompt;

/// Per-node run status (TS `WorkflowNodeRunStatus`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NodeRunStatus {
    /// Not started yet.
    Pending,
    /// Executor is running.
    Running,
    /// Executor returned outputs.
    Completed,
    /// Executor or input resolution failed.
    Failed,
    /// A previous node failed and the run stopped.
    Skipped,
}

/// One node's progress entry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeProgress {
    /// Node id.
    pub id: String,
    /// ComfyUI class type.
    pub class_type: String,
    /// Current status.
    pub status: NodeRunStatus,
    /// ISO-8601 UTC start timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<String>,
    /// ISO-8601 UTC end timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    /// Failure message for this node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Completed / total counters for a snapshot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgressCounts {
    /// Nodes in a terminal status (completed, failed, or skipped).
    pub done: usize,
    /// Total nodes in the run.
    pub total: usize,
}

/// A full progress snapshot emitted after every status change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressSnapshot {
    /// Per-node entries in topological order.
    pub nodes: Vec<NodeProgress>,
    /// Node that just started, when the snapshot marks one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_node_id: Option<String>,
    /// Completed / total counters.
    pub progress: ProgressCounts,
}

/// Build the initial all-pending snapshot for a validated order.
pub fn create_initial_progress(order: &[String], prompt: &WorkflowPrompt) -> Vec<NodeProgress> {
    order
        .iter()
        .map(|id| NodeProgress {
            id: id.clone(),
            class_type: prompt
                .get(id)
                .map(|node| node.class_type.clone())
                .unwrap_or_default(),
            status: NodeRunStatus::Pending,
            started_at: None,
            ended_at: None,
            error: None,
        })
        .collect()
}

/// Clone the node list into a snapshot, optionally marking the current node.
pub fn snapshot_from_nodes(
    nodes: &[NodeProgress],
    current_node_id: Option<&str>,
) -> ProgressSnapshot {
    let done = nodes
        .iter()
        .filter(|node| {
            matches!(
                node.status,
                NodeRunStatus::Completed | NodeRunStatus::Failed | NodeRunStatus::Skipped
            )
        })
        .count();
    ProgressSnapshot {
        nodes: nodes.to_vec(),
        current_node_id: current_node_id.map(str::to_owned),
        progress: ProgressCounts {
            done,
            total: nodes.len(),
        },
    }
}

/// Mark a node running and stamp `startedAt`.
pub fn mark_node_running(
    nodes: &mut [NodeProgress],
    node_id: &str,
    clock: &dyn Clock,
) -> ProgressSnapshot {
    if let Some(node) = nodes.iter_mut().find(|node| node.id == node_id) {
        node.status = NodeRunStatus::Running;
        node.started_at = Some(clock.now_iso8601());
    }
    snapshot_from_nodes(nodes, Some(node_id))
}

/// Mark a node completed and stamp `endedAt`.
pub fn mark_node_completed(
    nodes: &mut [NodeProgress],
    node_id: &str,
    clock: &dyn Clock,
) -> ProgressSnapshot {
    if let Some(node) = nodes.iter_mut().find(|node| node.id == node_id) {
        node.status = NodeRunStatus::Completed;
        node.ended_at = Some(clock.now_iso8601());
    }
    snapshot_from_nodes(nodes, None)
}

/// Mark a node failed with a message and skip every node after it in order.
///
/// Node's `markNodeFailed` skips the remainder of the topological order even
/// when those nodes were already terminal, so this mirrors that behavior.
pub fn mark_node_failed(
    nodes: &mut [NodeProgress],
    node_id: &str,
    error: &str,
    clock: &dyn Clock,
) -> ProgressSnapshot {
    if let Some(index) = nodes.iter().position(|node| node.id == node_id) {
        nodes[index].status = NodeRunStatus::Failed;
        nodes[index].error = Some(error.to_string());
        nodes[index].ended_at = Some(clock.now_iso8601());
        for node in &mut nodes[index + 1..] {
            node.status = NodeRunStatus::Skipped;
        }
    }
    snapshot_from_nodes(nodes, None)
}
