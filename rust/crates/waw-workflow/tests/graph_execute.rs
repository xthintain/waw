//! Execution skeleton tests: deterministic order, output collection,
//! per-node error propagation, and cancellation.

mod support;

use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use waw_workflow::{
    execute_graph, CancellationToken, ExecuteGraphOptions, IoType, NodeExecError, NodeKind,
    NodeRegistry, NodeRunStatus, ProgressCounts, ProgressSnapshot, WorkflowNodeDefinition,
    WorkflowRunStatus, CANCELLED_MESSAGE,
};

fn run(
    value: &Value,
    registry: &NodeRegistry,
    options: ExecuteGraphOptions<'_>,
) -> (waw_workflow::ExecuteGraphResult, Vec<String>) {
    let (prompt, order) = support::validated_prompt(value, registry);
    let result = support::block_on(execute_graph(&prompt, &order, registry, options));
    (result, order)
}

#[test]
fn executes_fixture_graph_and_collects_outputs() {
    let registry = support::fixture_registry();
    let snapshots = support::Snapshots::new();
    let observer = |snapshot: &ProgressSnapshot| snapshots.record(snapshot);
    let clock = support::FixedClock::default();
    let options =
        ExecuteGraphOptions::new("run-1", "session-1", "user-1", &clock).with_observer(&observer);

    let (result, order) = run(&support::sample_graph(), &registry, options);
    assert_eq!(order, ["1", "2", "3"]);
    assert_eq!(result.status, WorkflowRunStatus::Completed);
    assert_eq!(result.error, None);
    let outputs = result.outputs.clone().expect("successful run has outputs");
    assert_eq!(outputs.get("greeting"), Some(&json!("hello-world")));
    assert_eq!(
        serde_json::to_value(&result).expect("result serializes"),
        json!({
            "status": "completed",
            "outputs": {"greeting": "hello-world"}
        })
    );

    let all = snapshots.all();
    let running = all
        .iter()
        .find(|snapshot| snapshot.current_node_id.is_some())
        .expect("a running snapshot was emitted");
    assert_eq!(running.current_node_id.as_deref(), Some("1"));
    let running_json = serde_json::to_value(running).expect("snapshot serializes");
    assert_eq!(running_json["nodes"][0]["classType"], json!("InputText"));
    assert_eq!(running_json["nodes"][0]["status"], json!("running"));
    assert_eq!(running_json["currentNodeId"], json!("1"));
    assert_eq!(running_json["progress"], json!({"done": 0, "total": 3}));

    let last = all.last().expect("completed snapshot emitted");
    assert_eq!(last.progress, ProgressCounts { done: 3, total: 3 });
    assert_eq!(
        last.nodes
            .iter()
            .map(|node| node.status)
            .collect::<Vec<_>>(),
        vec![
            NodeRunStatus::Completed,
            NodeRunStatus::Completed,
            NodeRunStatus::Completed
        ]
    );
    assert_eq!(last.current_node_id, None);
    assert_eq!(
        last.nodes[0].started_at.as_deref(),
        Some(support::FIXED_NOW)
    );
    assert_eq!(last.nodes[2].ended_at.as_deref(), Some(support::FIXED_NOW));
}

#[test]
fn runs_nodes_in_deterministic_topological_order() {
    let log = Arc::new(Mutex::new(Vec::<String>::new()));
    let registry = NodeRegistry::new()
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("SourceA", "Source A", "fixture", "")
                .returns([IoType::String]),
            support::sync_node({
                let log = Arc::clone(&log);
                move |_inputs, _ctx| {
                    log.lock().expect("log").push("a".to_string());
                    Ok(vec![json!("a")])
                }
            }),
        ))
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("SourceB", "Source B", "fixture", "")
                .returns([IoType::String]),
            support::sync_node({
                let log = Arc::clone(&log);
                move |_inputs, _ctx| {
                    log.lock().expect("log").push("b".to_string());
                    Ok(vec![json!("b")])
                }
            }),
        ))
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("Merge", "Merge", "fixture", "")
                .required("text_a", IoType::String)
                .required("text_b", IoType::String)
                .returns([IoType::String]),
            support::sync_node({
                let log = Arc::clone(&log);
                move |inputs, _ctx| {
                    log.lock().expect("log").push("merge".to_string());
                    let text_a = inputs
                        .get("text_a")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let text_b = inputs
                        .get("text_b")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    Ok(vec![json!(format!("{text_a}{text_b}"))])
                }
            }),
        ))
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("Sink", "Sink", "fixture", "")
                .required("value", IoType::Any)
                .returns([IoType::Any]),
            support::sync_node({
                let log = Arc::clone(&log);
                move |inputs, _ctx| {
                    log.lock().expect("log").push("sink".to_string());
                    Ok(vec![inputs.get("value").cloned().unwrap_or(Value::Null)])
                }
            }),
        ));

    let value = json!({
        "1": {"class_type": "SourceA", "inputs": {}},
        "2": {"class_type": "SourceB", "inputs": {}},
        "3": {"class_type": "Merge", "inputs": {"text_a": ["1", 0], "text_b": ["2", 0]}},
        "4": {"class_type": "Sink", "inputs": {"value": ["3", 0]}}
    });
    let clock = support::FixedClock::default();
    let (result, order) = run(
        &value,
        &registry,
        ExecuteGraphOptions::new("run-2", "session-1", "user-1", &clock),
    );

    assert_eq!(order, ["1", "2", "3", "4"]);
    assert!(result.is_success(), "unexpected result: {result:?}");
    assert_eq!(*log.lock().expect("log"), vec!["a", "b", "merge", "sink"]);
}

#[test]
fn propagates_node_errors_and_skips_downstream() {
    let registry = support::fixture_registry().with_kind(NodeKind::new(
        WorkflowNodeDefinition::new("FailNode", "Fail Node", "fixture", "")
            .required("text", IoType::String)
            .returns([IoType::String]),
        support::sync_node(|_inputs, _ctx| Err(NodeExecError::new("fixture boom"))),
    ));
    let value = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "FailNode", "inputs": {"text": ["1", 0]}},
        "3": {"class_type": "Output", "inputs": {"value": ["2", 0]}}
    });

    let snapshots = support::Snapshots::new();
    let observer = |snapshot: &ProgressSnapshot| snapshots.record(snapshot);
    let clock = support::FixedClock::default();
    let (result, _) = run(
        &value,
        &registry,
        ExecuteGraphOptions::new("run-3", "session-1", "user-1", &clock).with_observer(&observer),
    );

    assert_eq!(result.status, WorkflowRunStatus::Failed);
    assert_eq!(result.error.as_deref(), Some("fixture boom"));
    assert_eq!(result.outputs, None);
    assert_eq!(
        serde_json::to_value(&result).expect("result serializes"),
        json!({"status": "failed", "error": "fixture boom"})
    );

    let last = snapshots.last().expect("failure snapshot emitted");
    assert_eq!(
        last.nodes
            .iter()
            .map(|node| node.status)
            .collect::<Vec<_>>(),
        vec![
            NodeRunStatus::Completed,
            NodeRunStatus::Failed,
            NodeRunStatus::Skipped
        ]
    );
    assert_eq!(last.nodes[1].error.as_deref(), Some("fixture boom"));
    assert_eq!(last.progress, ProgressCounts { done: 3, total: 3 });
}

#[test]
fn cancellation_stops_before_the_next_node() {
    let token = CancellationToken::new();
    let executed = Arc::new(Mutex::new(false));
    let registry = support::fixture_registry()
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("Cancel", "Cancel", "fixture", "").returns([IoType::Any]),
            support::sync_node(|_inputs, ctx| {
                ctx.cancellation.cancel();
                Ok(vec![Value::Null])
            }),
        ))
        .with_kind(NodeKind::new(
            WorkflowNodeDefinition::new("Record", "Record", "fixture", "")
                .required("value", IoType::Any)
                .returns([IoType::Any]),
            support::sync_node({
                let executed = Arc::clone(&executed);
                move |inputs, _ctx| {
                    *executed.lock().expect("executed flag") = true;
                    Ok(vec![inputs.get("value").cloned().unwrap_or(Value::Null)])
                }
            }),
        ));
    let value = json!({
        "1": {"class_type": "Cancel", "inputs": {}},
        "2": {"class_type": "Record", "inputs": {"value": ["1", 0]}},
        "3": {"class_type": "Output", "inputs": {"value": ["2", 0]}}
    });

    let snapshots = support::Snapshots::new();
    let observer = |snapshot: &ProgressSnapshot| snapshots.record(snapshot);
    let clock = support::FixedClock::default();
    let (result, _) = run(
        &value,
        &registry,
        ExecuteGraphOptions::new("run-4", "session-1", "user-1", &clock)
            .with_cancellation(token)
            .with_observer(&observer),
    );

    assert_eq!(result.status, WorkflowRunStatus::Cancelled);
    assert_eq!(result.error.as_deref(), Some(CANCELLED_MESSAGE));
    assert_eq!(result.outputs, None);
    assert!(!*executed.lock().expect("executed flag"));
    assert_eq!(
        serde_json::to_value(&result).expect("result serializes"),
        json!({"status": "cancelled", "error": CANCELLED_MESSAGE})
    );

    let last = snapshots.last().expect("cancellation snapshot emitted");
    assert_eq!(
        last.nodes
            .iter()
            .map(|node| node.status)
            .collect::<Vec<_>>(),
        vec![
            NodeRunStatus::Completed,
            NodeRunStatus::Failed,
            NodeRunStatus::Skipped
        ]
    );
    assert_eq!(last.nodes[1].error.as_deref(), Some(CANCELLED_MESSAGE));
}

#[test]
fn pre_cancelled_runs_fail_before_the_first_node() {
    let registry = support::fixture_registry();
    let token = CancellationToken::new();
    token.cancel();

    let snapshots = support::Snapshots::new();
    let observer = |snapshot: &ProgressSnapshot| snapshots.record(snapshot);
    let clock = support::FixedClock::default();
    let (result, _) = run(
        &support::sample_graph(),
        &registry,
        ExecuteGraphOptions::new("run-5", "session-1", "user-1", &clock)
            .with_cancellation(token)
            .with_observer(&observer),
    );

    assert_eq!(result.status, WorkflowRunStatus::Cancelled);
    assert_eq!(result.error.as_deref(), Some(CANCELLED_MESSAGE));
    let last = snapshots.last().expect("cancellation snapshot emitted");
    assert_eq!(last.nodes[0].status, NodeRunStatus::Failed);
    assert_eq!(last.nodes[0].error.as_deref(), Some(CANCELLED_MESSAGE));
    assert_eq!(last.nodes[1].status, NodeRunStatus::Skipped);
}

#[test]
fn reports_missing_executors() {
    let registry = NodeRegistry::new().with_definition(WorkflowNodeDefinition::new(
        "CatalogOnly",
        "Catalog Only",
        "fixture",
        "",
    ));
    let value = json!({"1": {"class_type": "CatalogOnly", "inputs": {}}});

    let snapshots = support::Snapshots::new();
    let observer = |snapshot: &ProgressSnapshot| snapshots.record(snapshot);
    let clock = support::FixedClock::default();
    let (result, _) = run(
        &value,
        &registry,
        ExecuteGraphOptions::new("run-6", "session-1", "user-1", &clock).with_observer(&observer),
    );

    assert_eq!(result.status, WorkflowRunStatus::Failed);
    assert_eq!(result.error.as_deref(), Some("no executor for CatalogOnly"));
    let last = snapshots.last().expect("failure snapshot emitted");
    assert_eq!(last.nodes[0].status, NodeRunStatus::Failed);
    assert_eq!(
        last.nodes[0].started_at.as_deref(),
        Some(support::FIXED_NOW)
    );
}

#[test]
fn reports_stuck_orders() {
    let registry = support::fixture_registry();
    let value = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "Output", "inputs": {"value": ["1", 0]}}
    });
    let (prompt, order) = support::validated_prompt(&value, &registry);
    assert_eq!(order, ["1", "2"]);

    let clock = support::FixedClock::default();
    let result = support::block_on(execute_graph(
        &prompt,
        &order[1..],
        &registry,
        ExecuteGraphOptions::new("run-7", "session-1", "user-1", &clock),
    ));

    assert_eq!(result.status, WorkflowRunStatus::Failed);
    assert_eq!(
        result.error.as_deref(),
        Some("workflow stuck: nodes never become ready: 2")
    );
}

#[test]
fn reports_unknown_nodes_in_the_order() {
    let registry = support::fixture_registry();
    let (prompt, _) = support::validated_prompt(&support::sample_graph(), &registry);
    let order = vec!["9".to_string()];

    let clock = support::FixedClock::default();
    let result = support::block_on(execute_graph(
        &prompt,
        &order,
        &registry,
        ExecuteGraphOptions::new("run-8", "session-1", "user-1", &clock),
    ));

    assert_eq!(result.status, WorkflowRunStatus::Failed);
    assert_eq!(result.error.as_deref(), Some("unknown node in order: 9"));
}

#[test]
fn output_keys_are_trimmed_and_fall_back_to_the_node_id() {
    let registry = support::fixture_registry();
    let clock = support::FixedClock::default();

    let named = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "hi"}},
        "2": {"class_type": "Output", "inputs": {
            "value": ["1", 0],
            "key": "  pretty  "
        }}
    });
    let (result, _) = run(
        &named,
        &registry,
        ExecuteGraphOptions::new("run-9", "session-1", "user-1", &clock),
    );
    let outputs = result.outputs.expect("outputs");
    assert_eq!(outputs.get("pretty"), Some(&json!("hi")));
    assert_eq!(outputs.len(), 1);

    let unnamed = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "hi"}},
        "2": {"class_type": "Output", "inputs": {"value": ["1", 0]}}
    });
    let (result, _) = run(
        &unnamed,
        &registry,
        ExecuteGraphOptions::new("run-10", "session-1", "user-1", &clock),
    );
    let outputs = result.outputs.expect("outputs");
    assert_eq!(outputs.get("2"), Some(&json!("hi")));
}
