//! `waw-workflow`: the pure workflow graph model and execution skeleton for
//! the WAW backend rewrite.
//!
//! This crate mirrors the observable semantics of
//! `services/agent-service/src/workflow` without its NestJS, Prisma, agent,
//! sandbox, or worker-process dependencies:
//!
//! - [`graph`] holds the ComfyUI API-prompt model, validation, topological
//!   ordering, input resolution, and run progress snapshots.
//! - [`nodes`] holds the ComfyUI `INPUT_TYPES` / `RETURN_TYPES` schema types
//!   plus the executor registry seam.
//! - [`runner`] executes a validated graph in deterministic topological order
//!   with cooperative cancellation and per-node error propagation.
//!
//! Batch 1 (T010) deliberately stops at the skeleton. The 14 concrete node
//! kinds, the per-run worker subprocess, the cgroup sandbox, template CRUD,
//! graph patching, slot filling, progress-file persistence, and the workflow
//! REST surface are Phase 5 work.

pub mod cancellation;
pub mod clock;
pub mod error;
pub mod graph;
pub mod nodes;
pub mod runner;

pub use cancellation::CancellationToken;
pub use clock::{Clock, SystemClock};
pub use error::GraphError;
pub use graph::model::{
    collect_upstream_ids, is_workflow_link, resolve_node_inputs, walk_inputs, workflow_link,
    NodeOutputs, WorkflowLink, WorkflowNode, WorkflowPrompt,
};
pub use graph::progress::{
    create_initial_progress, mark_node_completed, mark_node_failed, mark_node_running,
    snapshot_from_nodes, NodeProgress, NodeRunStatus, ProgressCounts, ProgressSnapshot,
};
pub use graph::validate::{topo_sort, validate_workflow_prompt, ValidateWorkflowResult};
pub use nodes::registry::{
    fn_node, FnNode, NetworkPolicy, NodeExecContext, NodeExecError, NodeExecutor, NodeFuture,
    NodeKind, NodeRegistry, ResolvedInputs,
};
pub use nodes::schema::{
    list_input_entries, object_info_entry, types_compatible, InputCategory, InputEntry, InputExtra,
    InputSpec, IoType, NodeInputTypes, WorkflowNodeDefinition,
};
pub use runner::execute_graph::{
    execute_graph, ExecuteGraphOptions, ExecuteGraphResult, ProgressObserver, CANCELLED_MESSAGE,
    OUTPUT_CLASS_TYPE,
};
pub use waw_contracts::WorkflowRunStatus;
