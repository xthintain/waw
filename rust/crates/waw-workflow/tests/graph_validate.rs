//! Validation behavior and error-string tests.

mod support;

use serde_json::json;
use waw_workflow::{
    validate_workflow_prompt, IoType, ValidateWorkflowResult, WorkflowNodeDefinition,
};

fn errors_of(result: &ValidateWorkflowResult) -> Vec<String> {
    assert!(!result.ok, "expected validation to fail");
    result.errors.clone().expect("failure carries errors")
}

#[test]
fn accepts_the_fixture_graph_and_returns_order() {
    let result = validate_workflow_prompt(&support::sample_graph(), &support::fixture_registry());
    assert!(result.ok);
    assert_eq!(
        result.order,
        Some(vec!["1".to_string(), "2".to_string(), "3".to_string()])
    );
    assert_eq!(result.errors, None);
    assert_eq!(
        serde_json::to_value(&result).expect("result serializes"),
        json!({"ok": true, "order": ["1", "2", "3"]})
    );
}

#[test]
fn rejects_non_object_prompts() {
    let registry = support::fixture_registry();
    for prompt in [json!(null), json!([]), json!("graph"), json!(7)] {
        let result = validate_workflow_prompt(&prompt, &registry);
        assert_eq!(
            errors_of(&result),
            vec!["prompt must be an object map of nodeId → node".to_string()]
        );
    }
}

#[test]
fn rejects_empty_prompts_and_serializes_without_order() {
    let result = validate_workflow_prompt(&json!({}), &support::fixture_registry());
    assert_eq!(errors_of(&result), vec!["prompt is empty".to_string()]);
    assert_eq!(
        serde_json::to_value(&result).expect("result serializes"),
        json!({"ok": false, "errors": ["prompt is empty"]})
    );
}

#[test]
fn rejects_invalid_node_shapes() {
    let prompt = json!({
        "a": null,
        "b": 7,
        "c": [],
        "d": {},
        "e": {"class_type": "   ", "inputs": {}}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec![
            "node a: invalid".to_string(),
            "node b: invalid".to_string(),
            "node c: class_type required".to_string(),
            "node d: class_type required".to_string(),
            "node e: class_type required".to_string(),
        ]
    );
}

#[test]
fn rejects_unknown_class_types() {
    let prompt = json!({"x": {"class_type": "Nope", "inputs": {}}});
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["node x: unknown class_type Nope".to_string()]
    );
}

#[test]
fn rejects_missing_required_inputs_and_non_object_inputs() {
    let missing = json!({"1": {"class_type": "InputText", "inputs": {}}});
    let result = validate_workflow_prompt(&missing, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["node 1: missing required input \"text\"".to_string()]
    );

    for inputs in [json!([]), json!("text"), json!(null)] {
        let prompt = json!({"1": {"class_type": "InputText", "inputs": inputs}});
        let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
        assert_eq!(
            errors_of(&result),
            vec!["node 1: inputs must be an object".to_string()]
        );
    }

    let absent = json!({"1": {"class_type": "InputText"}});
    let result = validate_workflow_prompt(&absent, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["node 1: inputs must be an object".to_string()]
    );
}

#[test]
fn reports_missing_edges_with_both_error_forms() {
    let prompt = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "Output", "inputs": {"value": ["9", 0]}}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec![
            "node 2.value: link to missing node 9".to_string(),
            "node 2: link to missing node 9".to_string(),
        ]
    );
}

#[test]
fn checks_links_on_unknown_input_keys_too() {
    let prompt = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "Output", "inputs": {"value": "x", "extra": ["9", 0]}}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec![
            "node 2.extra: link to missing node 9".to_string(),
            "node 2: link to missing node 9".to_string(),
        ]
    );
}

#[test]
fn rejects_out_of_range_output_slots() {
    let prompt = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "TextCombine", "inputs": {
            "text_a": ["1", 1],
            "text_b": "b"
        }}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["node 2.text_a: slot 1 out of range for InputText (outputs=1)".to_string()]
    );
}

#[test]
fn rejects_incompatible_slot_types() {
    let registry = support::fixture_registry().with_definition(support::int_sink_definition());
    let prompt = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "IntSink", "inputs": {"value": ["1", 0]}}
    });
    let result = validate_workflow_prompt(&prompt, &registry);
    assert_eq!(
        errors_of(&result),
        vec!["node 2.value: type mismatch InputText[0]:STRING → INT".to_string()]
    );
}

#[test]
fn any_and_agent_types_satisfy_the_linked_input() {
    let registry = support::fixture_registry()
        .with_definition(support::int_sink_definition())
        .with_definition(
            WorkflowNodeDefinition::new("Agentish", "Agentish", "fixture", "Agent-ish output.")
                .returns([IoType::AgentReply]),
        )
        .with_definition(
            WorkflowNodeDefinition::new("Toolish", "Toolish", "fixture", "Tool-ish output.")
                .returns([IoType::ToolResult]),
        )
        .with_definition(
            WorkflowNodeDefinition::new("AnySource", "Any Source", "fixture", "Any output.")
                .returns([IoType::Any]),
        )
        .with_definition(
            WorkflowNodeDefinition::new("JsonSink", "JSON Sink", "fixture", "JSON consumer.")
                .required("value", IoType::Json)
                .returns([IoType::Json]),
        );
    let prompt = json!({
        "1": {"class_type": "Agentish", "inputs": {}},
        "2": {"class_type": "JsonSink", "inputs": {"value": ["1", 0]}},
        "3": {"class_type": "AnySource", "inputs": {}},
        "4": {"class_type": "IntSink", "inputs": {"value": ["3", 0]}},
        "5": {"class_type": "Toolish", "inputs": {}},
        "6": {"class_type": "TextCombine", "inputs": {
            "text_a": ["5", 0],
            "text_b": "literal"
        }}
    });
    let result = validate_workflow_prompt(&prompt, &registry);
    assert!(result.ok, "unexpected errors: {:?}", result.errors);
}

#[test]
fn appends_cycle_error_and_suppresses_order() {
    let prompt = json!({
        "a": {"class_type": "Output", "inputs": {"value": ["b", 0]}},
        "b": {"class_type": "Output", "inputs": {"value": ["a", 0]}}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["graph contains a cycle".to_string()]
    );
    assert_eq!(result.order, None);
}

#[test]
fn deduplicates_errors_in_first_encounter_order() {
    let prompt = json!({
        "1": {"class_type": "InputText", "inputs": {"text": "x"}},
        "2": {"class_type": "Output", "inputs": {
            "value": ["9", 0],
            "key": ["9", 0]
        }}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec![
            "node 2.value: link to missing node 9".to_string(),
            "node 2.key: link to missing node 9".to_string(),
            "node 2: link to missing node 9".to_string(),
        ]
    );
}

#[test]
fn skips_edge_type_checks_for_unknown_source_definitions() {
    let prompt = json!({
        "1": {"class_type": "Output", "inputs": {"value": ["3", 0]}},
        "3": {"class_type": "Nope", "inputs": {}}
    });
    let result = validate_workflow_prompt(&prompt, &support::fixture_registry());
    assert_eq!(
        errors_of(&result),
        vec!["node 3: unknown class_type Nope".to_string()]
    );
}
