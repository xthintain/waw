//! Graph model, ComfyUI schema, and topological-order tests.

mod support;

use indexmap::IndexMap;
use serde_json::json;
use waw_workflow::{
    collect_upstream_ids, list_input_entries, object_info_entry, resolve_node_inputs, topo_sort,
    types_compatible, walk_inputs, workflow_link, InputCategory, InputExtra, InputSpec, IoType,
    NodeOutputs, WorkflowLink, WorkflowNodeDefinition, WorkflowPrompt,
};

#[test]
fn workflow_link_matches_comfy_shape() {
    assert_eq!(
        workflow_link(&json!(["1", 0])),
        Some(WorkflowLink {
            node_id: "1".to_string(),
            slot: 0
        })
    );
    assert_eq!(
        workflow_link(&json!(["1", -2])).map(|link| link.slot),
        Some(-2)
    );
    assert!(workflow_link(&json!(["1", 0.5])).is_none());
    assert!(workflow_link(&json!(["1"])).is_none());
    assert!(workflow_link(&json!(["1", 0, 2])).is_none());
    assert!(workflow_link(&json!([1, 0])).is_none());
    assert!(workflow_link(&json!("1")).is_none());
}

#[test]
fn walk_inputs_visits_links_in_javascript_key_order() {
    let value = json!({
        "b": [["2", 1], {"c": ["3", 0]}],
        "a": ["1", 0],
        "10": [["4", 0]],
        "2": [["5", 0]]
    });
    let mut seen = Vec::new();
    walk_inputs(&value, &mut |link| {
        seen.push((link.node_id.clone(), link.slot));
    });
    assert_eq!(
        seen,
        vec![
            ("5".to_string(), 0),
            ("4".to_string(), 0),
            ("2".to_string(), 1),
            ("3".to_string(), 0),
            ("1".to_string(), 0),
        ]
    );
}

#[test]
fn walk_inputs_does_not_descend_into_links() {
    let value = json!(["1", 0]);
    let mut count = 0;
    walk_inputs(&value, &mut |_| count += 1);
    assert_eq!(count, 1);
}

#[test]
fn collect_upstream_ids_dedupes_in_first_encounter_order() {
    let prompt = WorkflowPrompt::from_value(json!({
        "1": {"class_type": "InputText", "inputs": {"text": "a"}},
        "2": {"class_type": "InputText", "inputs": {"text": "b"}},
        "3": {"class_type": "TextCombine", "inputs": {
            "text_a": ["2", 0],
            "text_b": ["1", 0],
            "separator": {"again": [["2", 0], ["1", 0]]}
        }}
    }))
    .expect("prompt parses");

    assert_eq!(collect_upstream_ids(&prompt, "3"), vec!["2", "1"]);
    assert!(collect_upstream_ids(&prompt, "missing").is_empty());
}

#[test]
fn resolve_node_inputs_resolves_nested_links_and_literals() {
    let mut outputs = NodeOutputs::new();
    outputs.insert("1".to_string(), vec![json!("hi"), json!({"n": 1})]);
    let inputs: IndexMap<String, serde_json::Value> = serde_json::from_value(json!({
        "value": ["1", 0],
        "nested": {"list": [["1", 1]], "literal": true},
        "plain": 5
    }))
    .expect("inputs parse");

    let resolved = resolve_node_inputs(&inputs, &outputs).expect("inputs resolve");
    assert_eq!(resolved["value"], json!("hi"));
    assert_eq!(
        resolved["nested"],
        json!({"list": [{"n": 1}], "literal": true})
    );
    assert_eq!(resolved["plain"], json!(5));
}

#[test]
fn resolve_node_inputs_reports_missing_and_out_of_range_slots() {
    let outputs = NodeOutputs::new();
    let missing: IndexMap<String, serde_json::Value> =
        serde_json::from_value(json!({"value": ["9", 0]})).expect("inputs parse");
    let error = resolve_node_inputs(&missing, &outputs).expect_err("missing upstream");
    assert_eq!(error.to_string(), "missing upstream outputs for node 9");

    let mut outputs = NodeOutputs::new();
    outputs.insert("1".to_string(), vec![json!("only")]);
    let ranged: IndexMap<String, serde_json::Value> =
        serde_json::from_value(json!({"value": ["1", 2]})).expect("inputs parse");
    let error = resolve_node_inputs(&ranged, &outputs).expect_err("slot out of range");
    assert_eq!(error.to_string(), "slot 2 out of range for node 1");

    let negative: IndexMap<String, serde_json::Value> =
        serde_json::from_value(json!({"value": ["1", -1]})).expect("inputs parse");
    let error = resolve_node_inputs(&negative, &outputs).expect_err("negative slot");
    assert_eq!(error.to_string(), "slot -1 out of range for node 1");
}

#[test]
fn topo_sort_is_deterministic_for_a_diamond() {
    let prompt = json!({
        "4": {"class_type": "Output", "inputs": {"value": ["3", 0]}},
        "2": {"class_type": "InputText", "inputs": {"text": "b"}},
        "1": {"class_type": "InputText", "inputs": {"text": "a"}},
        "3": {"class_type": "TextCombine", "inputs": {
            "text_a": ["1", 0],
            "text_b": ["2", 0]
        }}
    });
    assert_eq!(
        topo_sort(&prompt),
        Some(vec!["1".into(), "2".into(), "3".into(), "4".into()])
    );
}

#[test]
fn topo_sort_returns_none_for_cycles() {
    let prompt = json!({
        "a": {"class_type": "Output", "inputs": {"value": ["b", 0]}},
        "b": {"class_type": "Output", "inputs": {"value": ["a", 0]}}
    });
    assert_eq!(topo_sort(&prompt), None);
}

#[test]
fn topo_sort_follows_javascript_key_order() {
    // Integer-like keys come first in ascending numeric order, then named
    // keys in insertion order.
    let prompt = json!({
        "b": {"class_type": "Noop", "inputs": {}},
        "10": {"class_type": "Noop", "inputs": {}},
        "a": {"class_type": "Noop", "inputs": {}},
        "2": {"class_type": "Noop", "inputs": {}}
    });
    assert_eq!(
        topo_sort(&prompt),
        Some(vec!["2".into(), "10".into(), "b".into(), "a".into()])
    );
}

#[test]
fn topo_sort_handles_empty_and_non_object_prompts() {
    assert_eq!(topo_sort(&json!({})), Some(Vec::new()));
    assert_eq!(topo_sort(&json!(null)), None);
    assert_eq!(topo_sort(&json!([])), None);
}

#[test]
fn types_compatible_matrix() {
    use IoType::{AgentReply, Any, Boolean, Int, Json, String as Text, ToolResult};

    assert!(types_compatible(Text, Text));
    assert!(types_compatible(Any, Int));
    assert!(types_compatible(Int, Any));
    assert!(types_compatible(AgentReply, Text));
    assert!(types_compatible(ToolResult, Text));
    assert!(types_compatible(AgentReply, Json));
    assert!(types_compatible(ToolResult, Json));

    assert!(!types_compatible(Int, Text));
    assert!(!types_compatible(Text, Json));
    assert!(!types_compatible(AgentReply, Int));
    assert!(!types_compatible(Boolean, Int));
}

#[test]
fn input_spec_accepts_bare_and_typed_comfy_forms() {
    let bare: InputSpec = serde_json::from_value(json!("STRING")).expect("bare spec parses");
    assert_eq!(bare.ty, IoType::String);
    assert_eq!(bare.extra, InputExtra::default());
    assert_eq!(
        serde_json::to_value(&bare).expect("spec serializes"),
        json!(["STRING", {}])
    );

    let typed: InputSpec = serde_json::from_value(json!([
        "FLOAT",
        { "default": 0, "step": 0.01, "tooltip": "amount" }
    ]))
    .expect("typed spec parses");
    assert_eq!(typed.ty, IoType::Float);
    assert_eq!(typed.extra.default_value, Some(json!(0)));
    assert_eq!(typed.extra.step, Some(0.01));
    assert_eq!(typed.extra.tooltip.as_deref(), Some("amount"));
    assert_eq!(
        serde_json::to_value(&typed).expect("spec serializes"),
        json!(["FLOAT", {"default": 0, "step": 0.01, "tooltip": "amount"}])
    );

    let short: InputSpec = serde_json::from_value(json!(["INT"])).expect("one-element array");
    assert_eq!(short.ty, IoType::Int);
    assert!(serde_json::from_value::<InputSpec>(json!(5)).is_err());
    assert!(serde_json::from_value::<InputSpec>(json!([])).is_err());
}

#[test]
fn list_input_entries_keeps_declaration_order() {
    let definition = WorkflowNodeDefinition::new("Demo", "Demo", "fixture", "Demo node.")
        .required("first", IoType::String)
        .required("second", IoType::Int)
        .optional("third", IoType::String)
        .hidden("fourth", IoType::Json);

    let entries = list_input_entries(&definition);
    let names: Vec<&str> = entries.iter().map(|entry| entry.name).collect();
    let categories: Vec<InputCategory> = entries.iter().map(|entry| entry.category).collect();
    assert_eq!(names, vec!["first", "second", "third", "fourth"]);
    assert_eq!(
        categories,
        vec![
            InputCategory::Required,
            InputCategory::Required,
            InputCategory::Optional,
            InputCategory::Hidden
        ]
    );
}

#[test]
fn object_info_entry_matches_comfyui_shape() {
    let definition = WorkflowNodeDefinition::new("Demo", "Demo Node", "utils", "Demo desc.")
        .required(
            "text",
            InputSpec::with_extra(IoType::String, InputExtra::default().multiline(true)),
        )
        .optional("key", IoType::String)
        .hidden("trace", IoType::String)
        .returns([IoType::String, IoType::Json])
        .search_aliases(["demo"])
        .output_tooltips(["first", "second"]);

    let entry = object_info_entry(&definition);
    assert_eq!(entry["class_type"], json!("Demo"));
    assert_eq!(entry["display_name"], json!("Demo Node"));
    assert_eq!(entry["category"], json!("utils"));
    assert_eq!(entry["description"], json!("Demo desc."));
    assert_eq!(entry["search_aliases"], json!(["demo"]));
    assert_eq!(
        entry["input"]["required"]["text"],
        json!(["STRING", {"multiline": true}])
    );
    assert_eq!(entry["input"]["optional"]["key"], json!(["STRING", {}]));
    assert!(entry["input"]["required"].get("trace").is_none());
    assert!(entry["input"]["optional"].get("trace").is_none());
    assert_eq!(entry["output"], json!(["STRING", "JSON"]));
    assert_eq!(entry["output_name"], json!(["out_0", "out_1"]));
    assert_eq!(entry["output_tooltips"], json!(["first", "second"]));
}

#[test]
fn workflow_prompt_round_trips_after_validation() {
    let value = json!({
        "1": {
            "class_type": "InputText",
            "inputs": {"text": "x"},
            "_meta": {"title": "Start"}
        },
        "2": {"class_type": "Output", "inputs": {"value": ["1", 0]}}
    });
    let prompt = WorkflowPrompt::from_value(value.clone()).expect("prompt parses");
    assert_eq!(prompt.len(), 2);
    assert_eq!(prompt["1"].class_type, "InputText");
    assert_eq!(prompt["1"].meta, Some(json!({"title": "Start"})));
    assert_eq!(
        serde_json::to_value(&prompt).expect("prompt serializes"),
        value
    );
}
