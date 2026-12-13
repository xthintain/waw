//! Node executor seam: definitions, async executors, and the registry.
//!
//! Batch 1 ships the trait and registry only. The 14 concrete kinds from
//! `services/agent-service/src/workflow/nodes/kinds` (Agent, Tool, Input*,
//! Output, TextCombine, TextTemplate, JsonGet, Switch, Note) land in Phase 5,
//! together with the real `NodeExecContext` services (AgentRunner, memory,
//! tools, sandbox). Fixtures in this crate's tests demonstrate the seam.

use std::fmt;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::schema::{object_info_entry, WorkflowNodeDefinition};
use crate::cancellation::CancellationToken;

/// Resolved literal inputs passed to a node executor.
pub type ResolvedInputs = IndexMap<String, Value>;

/// Boxed node future; every executor is async because real nodes call tools
/// and LLMs.
pub type NodeFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Vec<Value>, NodeExecError>> + Send + 'a>>;

/// Sandbox network policy visible to a node (TS `network: 'allow' | 'deny'`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NetworkPolicy {
    /// Network access is permitted.
    #[default]
    Allow,
    /// Network access must be denied.
    Deny,
}

/// Error returned by a node executor. The message is passed through to the
/// run error verbatim (TS `Error.message`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NodeExecError {
    message: String,
}

impl NodeExecError {
    /// Wrap a user-facing message.
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    /// The user-facing message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for NodeExecError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for NodeExecError {}

impl From<String> for NodeExecError {
    fn from(message: String) -> Self {
        Self::new(message)
    }
}

impl From<&str> for NodeExecError {
    fn from(message: &str) -> Self {
        Self::new(message)
    }
}

/// Per-node execution context.
///
/// Batch 1 carries the run identity, network policy, and cancellation token.
/// Sandbox paths, cgroup slices, AgentRunner, conversation memory, and tool
/// services are injected in Phase 5 when the concrete kinds are ported.
#[derive(Clone, Debug)]
pub struct NodeExecContext {
    /// Owning run id.
    pub run_id: String,
    /// Bound session id (Agent nodes write conversation there).
    pub session_id: String,
    /// Owning user id (cross-tenant guard lives at the service layer).
    pub user_id: String,
    /// Sandbox network policy.
    pub network: NetworkPolicy,
    /// Cooperative cancellation for the whole run.
    pub cancellation: CancellationToken,
}

/// One executable node kind.
pub trait NodeExecutor: Send + Sync {
    /// Execute with resolved inputs and the run context.
    fn execute(&self, inputs: ResolvedInputs, ctx: NodeExecContext) -> NodeFuture<'_>;
}

/// Adapter that turns an async closure into a [`NodeExecutor`].
pub struct FnNode<F> {
    executor: F,
}

impl<F> FnNode<F> {
    /// Wrap the closure.
    pub fn new(executor: F) -> Self {
        Self { executor }
    }
}

impl<F> NodeExecutor for FnNode<F>
where
    F: Fn(ResolvedInputs, NodeExecContext) -> NodeFuture<'static> + Send + Sync,
{
    fn execute(&self, inputs: ResolvedInputs, ctx: NodeExecContext) -> NodeFuture<'_> {
        (self.executor)(inputs, ctx)
    }
}

/// Convenience constructor for [`FnNode`].
pub fn fn_node<F>(executor: F) -> FnNode<F> {
    FnNode::new(executor)
}

/// A definition paired with an optional executor.
///
/// Definitions alone are enough for validation and `/object_info`; execution
/// reports `no executor for {class_type}` until one is attached, which keeps
/// catalog-only registrations useful (and mirrors Node's runner branch).
pub struct NodeKind {
    definition: WorkflowNodeDefinition,
    executor: Option<Arc<dyn NodeExecutor>>,
}

impl NodeKind {
    /// Catalog entry without an executor.
    pub fn definition_only(definition: WorkflowNodeDefinition) -> Self {
        Self {
            definition,
            executor: None,
        }
    }

    /// Definition plus executor.
    pub fn new(definition: WorkflowNodeDefinition, executor: impl NodeExecutor + 'static) -> Self {
        Self {
            definition,
            executor: Some(Arc::new(executor)),
        }
    }

    /// The ComfyUI definition.
    pub fn definition(&self) -> &WorkflowNodeDefinition {
        &self.definition
    }

    /// The executor, when one is attached.
    pub fn executor(&self) -> Option<&dyn NodeExecutor> {
        self.executor.as_deref()
    }
}

/// Ordered registry of node kinds (`class_type → NodeKind`).
#[derive(Default)]
pub struct NodeRegistry {
    kinds: IndexMap<String, NodeKind>,
}

impl NodeRegistry {
    /// Empty registry.
    pub fn new() -> Self {
        Self::default()
    }

    /// Builder-style registration.
    pub fn with_kind(mut self, kind: NodeKind) -> Self {
        self.register(kind);
        self
    }

    /// Builder-style catalog-only registration.
    pub fn with_definition(mut self, definition: WorkflowNodeDefinition) -> Self {
        self.register_definition(definition);
        self
    }

    /// Register (or replace) a node kind.
    pub fn register(&mut self, kind: NodeKind) {
        self.kinds
            .insert(kind.definition().class_type.clone(), kind);
    }

    /// Register a definition without an executor.
    pub fn register_definition(&mut self, definition: WorkflowNodeDefinition) {
        self.register(NodeKind::definition_only(definition));
    }

    /// Look up a registered kind.
    pub fn get(&self, class_type: &str) -> Option<&NodeKind> {
        self.kinds.get(class_type)
    }

    /// Look up a definition (handier for validation).
    pub fn definition(&self, class_type: &str) -> Option<&WorkflowNodeDefinition> {
        self.get(class_type).map(NodeKind::definition)
    }

    /// All kinds in registration order.
    pub fn kinds(&self) -> impl Iterator<Item = &NodeKind> {
        self.kinds.values()
    }

    /// Number of registered kinds.
    pub fn len(&self) -> usize {
        self.kinds.len()
    }

    /// Whether the registry is empty.
    pub fn is_empty(&self) -> bool {
        self.kinds.is_empty()
    }

    /// ComfyUI `/object_info` map in registration order.
    pub fn object_info(&self) -> Value {
        let mut info = serde_json::Map::new();
        for kind in self.kinds.values() {
            info.insert(
                kind.definition().class_type.clone(),
                object_info_entry(kind.definition()),
            );
        }
        Value::Object(info)
    }
}

impl FromIterator<NodeKind> for NodeRegistry {
    fn from_iter<T: IntoIterator<Item = NodeKind>>(iter: T) -> Self {
        let mut registry = Self::new();
        for kind in iter {
            registry.register(kind);
        }
        registry
    }
}
