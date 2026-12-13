//! Graph-level errors and their observable message text.
//!
//! The strings here are the same ones the Node runner throws
//! (`services/agent-service/src/workflow/graph/types.ts` and
//! `runner/execute-graph.ts`); `ExecuteGraphResult.error` carries them
//! verbatim.

use std::fmt;

/// A failure that can abort a graph run outside a node executor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GraphError {
    /// An input link points at an upstream node that has not produced outputs.
    MissingUpstreamOutputs { node_id: String },
    /// An input link names an output slot the upstream node does not have.
    SlotOutOfRange { node_id: String, slot: i64 },
    /// The class type has no registered executor.
    NoExecutor { class_type: String },
    /// A node executor returned an error; the message is already user-facing.
    NodeFailed { node_id: String, message: String },
    /// No pending node can make progress (missing prerequisites or bad order).
    Stuck { nodes: Vec<String> },
    /// The supplied order names a node that is absent from the prompt.
    UnknownNode { node_id: String },
}

impl GraphError {
    /// Message text stored in `ExecuteGraphResult.error`.
    pub fn message(&self) -> String {
        match self {
            Self::MissingUpstreamOutputs { node_id } => {
                format!("missing upstream outputs for node {node_id}")
            }
            Self::SlotOutOfRange { node_id, slot } => {
                format!("slot {slot} out of range for node {node_id}")
            }
            Self::NoExecutor { class_type } => format!("no executor for {class_type}"),
            Self::NodeFailed { message, .. } => message.clone(),
            Self::Stuck { nodes } => {
                format!(
                    "workflow stuck: nodes never become ready: {}",
                    nodes.join(", ")
                )
            }
            Self::UnknownNode { node_id } => format!("unknown node in order: {node_id}"),
        }
    }
}

impl fmt::Display for GraphError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message())
    }
}

impl std::error::Error for GraphError {}
