//! Deterministic graph execution skeleton.
//!
//! Mirrors the observable pieces of
//! `services/agent-service/src/workflow/runner/execute-graph.ts`:
//! - nodes run in the validated topological order;
//! - each node receives resolved inputs and returns one value per output slot;
//! - `Output` nodes collect their first output into the run outputs map, using
//!   the trimmed `key` input when present and the node id otherwise;
//! - a cancelled run stops before the next node and reports
//!   `run cancelled or timed out`;
//! - a failing node marks itself failed, marks the rest of the order skipped,
//!   and propagates its message as the run error.
//!
//! The ready-pool scheduler with `maxConcurrent`, per-node timeouts, the
//! per-run worker process, and cgroup limits are Phase 5 work. This skeleton
//! runs one node at a time so order is deterministic.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use waw_contracts::WorkflowRunStatus;

use crate::cancellation::CancellationToken;
use crate::clock::Clock;
use crate::error::GraphError;
use crate::graph::model::{collect_upstream_ids, resolve_node_inputs, NodeOutputs, WorkflowPrompt};
use crate::graph::progress::{
    create_initial_progress, mark_node_completed, mark_node_failed, mark_node_running,
    ProgressSnapshot,
};
use crate::nodes::registry::{
    NetworkPolicy, NodeExecContext, NodeKind, NodeRegistry, ResolvedInputs,
};

/// Error message used when a run is cancelled (TS exact text).
pub const CANCELLED_MESSAGE: &str = "run cancelled or timed out";

/// Class type whose first output is collected into the run outputs map.
pub const OUTPUT_CLASS_TYPE: &str = "Output";

/// Result of one graph run. Field presence matches Node: `outputs` on success,
/// `error` on failure/cancellation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ExecuteGraphResult {
    /// Terminal run status.
    pub status: WorkflowRunStatus,
    /// Collected `Output` node values, keyed by `key` or node id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outputs: Option<IndexMap<String, Value>>,
    /// Failure / cancellation message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ExecuteGraphResult {
    /// Successful run with collected outputs.
    pub fn completed(outputs: IndexMap<String, Value>) -> Self {
        Self {
            status: WorkflowRunStatus::Completed,
            outputs: Some(outputs),
            error: None,
        }
    }

    /// Terminal run with an error message.
    pub fn with_error(status: WorkflowRunStatus, error: impl Into<String>) -> Self {
        Self {
            status,
            outputs: None,
            error: Some(error.into()),
        }
    }

    /// Failed run.
    pub fn failed(error: impl Into<String>) -> Self {
        Self::with_error(WorkflowRunStatus::Failed, error)
    }

    /// Cancelled run.
    pub fn cancelled(error: impl Into<String>) -> Self {
        Self::with_error(WorkflowRunStatus::Cancelled, error)
    }

    /// Whether the run completed.
    pub fn is_success(&self) -> bool {
        self.status == WorkflowRunStatus::Completed
    }
}

/// Receives a snapshot after every progress transition.
pub trait ProgressObserver: Send + Sync {
    /// Called synchronously by the runner.
    fn on_progress(&self, snapshot: &ProgressSnapshot);
}

impl<F> ProgressObserver for F
where
    F: Fn(&ProgressSnapshot) + Send + Sync,
{
    fn on_progress(&self, snapshot: &ProgressSnapshot) {
        self(snapshot);
    }
}

/// Run-scoped inputs for [`execute_graph`].
pub struct ExecuteGraphOptions<'a> {
    /// Owning run id.
    pub run_id: &'a str,
    /// Bound session id.
    pub session_id: &'a str,
    /// Owning user id.
    pub user_id: &'a str,
    /// Sandbox network policy handed to every node.
    pub network: NetworkPolicy,
    /// Cancellation flag for this run.
    pub cancellation: CancellationToken,
    /// Timestamp source for progress entries.
    pub clock: &'a dyn Clock,
    /// Optional progress sink.
    pub observer: Option<&'a dyn ProgressObserver>,
}

impl<'a> ExecuteGraphOptions<'a> {
    /// Default options for a run (`allow` network, fresh cancellation token,
    /// no observer).
    pub fn new(
        run_id: &'a str,
        session_id: &'a str,
        user_id: &'a str,
        clock: &'a dyn Clock,
    ) -> Self {
        Self {
            run_id,
            session_id,
            user_id,
            network: NetworkPolicy::Allow,
            cancellation: CancellationToken::new(),
            clock,
            observer: None,
        }
    }

    /// Attach a progress observer.
    pub fn with_observer(mut self, observer: &'a dyn ProgressObserver) -> Self {
        self.observer = Some(observer);
        self
    }

    /// Use an existing cancellation token.
    pub fn with_cancellation(mut self, cancellation: CancellationToken) -> Self {
        self.cancellation = cancellation;
        self
    }

    /// Override the sandbox network policy.
    pub fn with_network(mut self, network: NetworkPolicy) -> Self {
        self.network = network;
        self
    }
}

/// Execute a validated prompt in `order`, one node at a time.
///
/// `order` is the topological order returned by
/// [`crate::graph::validate::validate_workflow_prompt`]. The runner still
/// checks readiness and reports `workflow stuck: ...` if the order cannot
/// satisfy the graph.
pub async fn execute_graph(
    prompt: &WorkflowPrompt,
    order: &[String],
    registry: &NodeRegistry,
    options: ExecuteGraphOptions<'_>,
) -> ExecuteGraphResult {
    let mut nodes = create_initial_progress(order, prompt);
    let mut outputs: NodeOutputs = IndexMap::new();
    let mut collected: IndexMap<String, Value> = IndexMap::new();
    let mut pending: Vec<String> = order.to_vec();
    let context = NodeExecContext {
        run_id: options.run_id.to_string(),
        session_id: options.session_id.to_string(),
        user_id: options.user_id.to_string(),
        network: options.network,
        cancellation: options.cancellation.clone(),
    };

    loop {
        if pending.is_empty() {
            return ExecuteGraphResult::completed(collected);
        }

        let Some(position) = pending
            .iter()
            .position(|id| upstream_ready(prompt, id, &outputs))
        else {
            return graph_failure(GraphError::Stuck { nodes: pending }.message(), &options);
        };
        let node_id = pending.remove(position);
        let Some(node) = prompt.get(&node_id) else {
            return graph_failure(GraphError::UnknownNode { node_id }.message(), &options);
        };

        if options.cancellation.is_cancelled() {
            let snapshot = mark_node_failed(&mut nodes, &node_id, CANCELLED_MESSAGE, options.clock);
            emit(&options, &snapshot);
            return ExecuteGraphResult::cancelled(CANCELLED_MESSAGE);
        }

        let snapshot = mark_node_running(&mut nodes, &node_id, options.clock);
        emit(&options, &snapshot);

        let Some(executor) = registry.get(&node.class_type).and_then(NodeKind::executor) else {
            let message = GraphError::NoExecutor {
                class_type: node.class_type.clone(),
            }
            .message();
            let snapshot = mark_node_failed(&mut nodes, &node_id, &message, options.clock);
            emit(&options, &snapshot);
            return graph_failure(message, &options);
        };

        let resolved = match resolve_node_inputs(&node.inputs, &outputs) {
            Ok(resolved) => resolved,
            Err(error) => {
                let message = error.message();
                let snapshot = mark_node_failed(&mut nodes, &node_id, &message, options.clock);
                emit(&options, &snapshot);
                return graph_failure(message, &options);
            }
        };

        let output_key =
            (node.class_type == OUTPUT_CLASS_TYPE).then(|| resolve_output_key(&resolved, &node_id));

        match executor.execute(resolved, context.clone()).await {
            Ok(node_outputs) => {
                if let Some(key) = output_key {
                    collected.insert(key, node_outputs.first().cloned().unwrap_or(Value::Null));
                }
                outputs.insert(node_id.clone(), node_outputs);
                let snapshot = mark_node_completed(&mut nodes, &node_id, options.clock);
                emit(&options, &snapshot);
            }
            Err(error) => {
                let message = error.message().to_string();
                let snapshot = mark_node_failed(&mut nodes, &node_id, &message, options.clock);
                emit(&options, &snapshot);
                return graph_failure(message, &options);
            }
        }
    }
}

fn upstream_ready(prompt: &WorkflowPrompt, node_id: &str, outputs: &NodeOutputs) -> bool {
    collect_upstream_ids(prompt, node_id)
        .iter()
        .all(|upstream| outputs.contains_key(upstream))
}

fn resolve_output_key(inputs: &ResolvedInputs, node_id: &str) -> String {
    inputs
        .get("key")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|key| !key.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| node_id.to_owned())
}

fn graph_failure(message: String, options: &ExecuteGraphOptions<'_>) -> ExecuteGraphResult {
    let status = if options.cancellation.is_cancelled() {
        WorkflowRunStatus::Cancelled
    } else {
        WorkflowRunStatus::Failed
    };
    ExecuteGraphResult::with_error(status, message)
}

fn emit(options: &ExecuteGraphOptions<'_>, snapshot: &ProgressSnapshot) {
    if let Some(observer) = options.observer {
        observer.on_progress(snapshot);
    }
}
