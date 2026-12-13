//! Shared fixtures for the `waw-workflow` integration tests.
//!
//! Only the three node kinds the fixture graph needs are implemented here,
//! and only at test scope: the production crate deliberately does not port
//! the 14 agent-service node kinds yet.

#![allow(dead_code)] // each test target uses a different subset

use std::future::Future;
use std::sync::Mutex;
use std::task::{Context, Poll, Waker};

use serde_json::Value;
use waw_workflow::{
    fn_node, validate_workflow_prompt, Clock, InputExtra, InputSpec, IoType, NodeExecContext,
    NodeExecError, NodeExecutor, NodeFuture, NodeKind, NodeRegistry, ProgressSnapshot,
    ResolvedInputs, WorkflowNodeDefinition, WorkflowPrompt,
};

/// Timestamp returned by [`FixedClock`].
pub const FIXED_NOW: &str = "2026-12-12T00:00:00.000Z";

/// Deterministic clock for progress assertions.
#[derive(Clone, Debug)]
pub struct FixedClock {
    now: String,
}

impl FixedClock {
    /// Clock pinned to `now`.
    pub fn new(now: impl Into<String>) -> Self {
        Self { now: now.into() }
    }
}

impl Default for FixedClock {
    fn default() -> Self {
        Self::new(FIXED_NOW)
    }
}

impl Clock for FixedClock {
    fn now_iso8601(&self) -> String {
        self.now.clone()
    }
}

/// Collects every progress snapshot the runner emits.
#[derive(Default)]
pub struct Snapshots {
    snapshots: Mutex<Vec<ProgressSnapshot>>,
}

impl Snapshots {
    /// Empty collector.
    pub fn new() -> Self {
        Self::default()
    }

    /// Append one snapshot.
    pub fn record(&self, snapshot: &ProgressSnapshot) {
        self.snapshots
            .lock()
            .expect("snapshot lock poisoned")
            .push(snapshot.clone());
    }

    /// All snapshots in emission order.
    pub fn all(&self) -> Vec<ProgressSnapshot> {
        self.snapshots
            .lock()
            .expect("snapshot lock poisoned")
            .clone()
    }

    /// The last emitted snapshot.
    pub fn last(&self) -> Option<ProgressSnapshot> {
        self.all().last().cloned()
    }
}

/// Minimal executor for the immediate, runtime-free futures used in tests.
pub fn block_on<F: Future>(future: F) -> F::Output {
    let mut future = Box::pin(future);
    let mut context = Context::from_waker(Waker::noop());
    for _ in 0..1_000 {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(output) => return output,
            Poll::Pending => std::thread::yield_now(),
        }
    }
    panic!("future never became ready; fixture executors must complete without an external wake");
}

/// Wrap a synchronous fixture executor into the async [`NodeExecutor`] trait.
pub fn sync_node<F>(execute: F) -> impl NodeExecutor + 'static
where
    F: Fn(ResolvedInputs, &NodeExecContext) -> Result<Vec<Value>, NodeExecError>
        + Send
        + Sync
        + 'static,
{
    fn_node(move |inputs, ctx| -> NodeFuture<'static> {
        let result = execute(inputs, &ctx);
        Box::pin(async move { result })
    })
}

/// Fixture `InputText` definition (STRING in, STRING out).
pub fn input_text_definition() -> WorkflowNodeDefinition {
    WorkflowNodeDefinition::new("InputText", "Text Input", "input", "Fixture string entry.")
        .required(
            "text",
            InputSpec::with_extra(IoType::String, InputExtra::default().multiline(true)),
        )
        .returns([IoType::String])
        .return_names(["text"])
}

/// Fixture `TextCombine` definition (two strings plus an optional separator).
pub fn text_combine_definition() -> WorkflowNodeDefinition {
    WorkflowNodeDefinition::new("TextCombine", "Combine Text", "text", "Fixture concat.")
        .required("text_a", IoType::String)
        .required("text_b", IoType::String)
        .optional(
            "separator",
            InputSpec::with_extra(IoType::String, InputExtra::with_default("\n")),
        )
        .returns([IoType::String])
        .return_names(["text"])
}

/// Fixture `Output` definition (ANY in, ANY out, optional key).
pub fn output_definition() -> WorkflowNodeDefinition {
    WorkflowNodeDefinition::new("Output", "Output", "output", "Fixture output sink.")
        .required("value", IoType::Any)
        .optional("key", IoType::String)
        .returns([IoType::Any])
        .return_names(["value"])
}

/// Catalog-only `INT` sink used by type-mismatch validation tests.
pub fn int_sink_definition() -> WorkflowNodeDefinition {
    WorkflowNodeDefinition::new("IntSink", "Int Sink", "fixture", "Fixture int consumer.")
        .required("value", IoType::Int)
        .returns([IoType::Int])
        .return_names(["value"])
}

/// Registry with the three executable fixture kinds (no `IntSink`).
pub fn fixture_registry() -> NodeRegistry {
    NodeRegistry::new()
        .with_kind(NodeKind::new(
            input_text_definition(),
            sync_node(|inputs, _ctx| {
                let text = text_input(&inputs, "text");
                Ok(vec![Value::String(text.to_owned())])
            }),
        ))
        .with_kind(NodeKind::new(
            text_combine_definition(),
            sync_node(|inputs, _ctx| {
                let text_a = text_input(&inputs, "text_a");
                let text_b = text_input(&inputs, "text_b");
                let separator = inputs
                    .get("separator")
                    .and_then(Value::as_str)
                    .unwrap_or("\n");
                Ok(vec![Value::String(format!("{text_a}{separator}{text_b}"))])
            }),
        ))
        .with_kind(NodeKind::new(
            output_definition(),
            sync_node(|inputs, _ctx| Ok(vec![inputs.get("value").cloned().unwrap_or(Value::Null)])),
        ))
}

/// The checked-in fixture graph (`InputText → TextCombine → Output`).
pub fn sample_graph() -> Value {
    serde_json::from_str(include_str!("../fixtures/sample-graph.json"))
        .expect("sample graph fixture is valid JSON")
}

/// Validate `value`, then parse it into the typed prompt. Panics when invalid.
pub fn validated_prompt(value: &Value, registry: &NodeRegistry) -> (WorkflowPrompt, Vec<String>) {
    let result = validate_workflow_prompt(value, registry);
    assert!(
        result.ok,
        "expected a valid graph, got errors: {:?}",
        result.errors
    );
    let order = result.order.expect("valid result carries an order");
    let prompt = WorkflowPrompt::from_value(value.clone()).expect("validated prompt parses");
    (prompt, order)
}

fn text_input<'a>(inputs: &'a ResolvedInputs, key: &str) -> &'a str {
    inputs.get(key).and_then(Value::as_str).unwrap_or_default()
}
