//! ComfyUI prompt validation and Kahn topological ordering.
//!
//! Mirrors `services/agent-service/src/workflow/graph/validate.ts`:
//! - unknown `class_type`, missing required inputs, missing links, slot range,
//!   and `typesCompatible` checks are reported per input;
//! - errors are deduplicated in first-encounter order;
//! - cycles append `graph contains a cycle` and suppress `order`;
//! - a successful result carries the deterministic topological order.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::graph::model::{js_ordered_keys, walk_inputs, workflow_link};
use crate::nodes::registry::NodeRegistry;
use crate::nodes::schema::{list_input_entries, types_compatible, InputCategory};

/// Observable response of `POST /workflows/validate`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidateWorkflowResult {
    /// True only when no errors were collected.
    pub ok: bool,
    /// Deterministic topological order; present only on success.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<Vec<String>>,
    /// Error strings; present only on failure.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub errors: Option<Vec<String>>,
}

impl ValidateWorkflowResult {
    /// Successful validation with a topological order.
    pub fn success(order: Vec<String>) -> Self {
        Self {
            ok: true,
            order: Some(order),
            errors: None,
        }
    }

    /// Failed validation with already-deduplicated errors.
    pub fn failure(errors: Vec<String>) -> Self {
        Self {
            ok: false,
            order: None,
            errors: Some(errors),
        }
    }
}

/// Validate a ComfyUI API prompt against the registered node definitions.
///
/// `prompt` is the raw JSON body so malformed nodes are reported instead of
/// failing deserialization. `registry` supplies the known class types and
/// their `INPUT_TYPES` / `RETURN_TYPES`.
pub fn validate_workflow_prompt(prompt: &Value, registry: &NodeRegistry) -> ValidateWorkflowResult {
    let Some(graph) = prompt.as_object() else {
        return ValidateWorkflowResult::failure(vec![
            "prompt must be an object map of nodeId → node".to_string(),
        ]);
    };
    if graph.is_empty() {
        return ValidateWorkflowResult::failure(vec!["prompt is empty".to_string()]);
    }

    let ids = js_ordered_keys(graph.keys());
    let mut errors: Vec<String> = Vec::new();

    for id in ids {
        let Some(node_value) = graph.get(id) else {
            continue;
        };
        let Some(node) = node_value.as_object() else {
            if node_value.is_array() {
                // `typeof [] === 'object'` in JS, so an array reaches the
                // class_type check rather than the generic invalid branch.
                errors.push(format!("node {id}: class_type required"));
            } else {
                errors.push(format!("node {id}: invalid"));
            }
            continue;
        };

        let Some(class_type) = node.get("class_type").and_then(Value::as_str) else {
            errors.push(format!("node {id}: class_type required"));
            continue;
        };
        if class_type.trim().is_empty() {
            errors.push(format!("node {id}: class_type required"));
            continue;
        }
        let Some(definition) = registry.definition(class_type) else {
            errors.push(format!("node {id}: unknown class_type {class_type}"));
            continue;
        };

        let Some(inputs_value) = node.get("inputs") else {
            errors.push(format!("node {id}: inputs must be an object"));
            continue;
        };
        let Some(inputs) = inputs_value.as_object() else {
            errors.push(format!("node {id}: inputs must be an object"));
            continue;
        };

        let entries = list_input_entries(definition);
        let by_name: HashMap<&str, _> = entries.iter().map(|entry| (entry.name, *entry)).collect();

        for entry in &entries {
            if entry.category == InputCategory::Required && !inputs.contains_key(entry.name) {
                errors.push(format!(
                    "node {id}: missing required input \"{}\"",
                    entry.name
                ));
            }
        }

        for input_name in js_ordered_keys(inputs.keys()) {
            let Some(raw) = inputs.get(input_name) else {
                continue;
            };
            let Some(entry) = by_name.get(input_name.as_str()) else {
                // Unknown inputs are tolerated, but links still have to point
                // at an existing node.
                if let Some(link) = workflow_link(raw) {
                    if !graph.contains_key(&link.node_id) {
                        errors.push(format!(
                            "node {id}.{input_name}: link to missing node {}",
                            link.node_id
                        ));
                    }
                }
                continue;
            };
            let Some(link) = workflow_link(raw) else {
                continue;
            };
            let Some(source_value) = graph.get(&link.node_id) else {
                errors.push(format!(
                    "node {id}.{input_name}: link to missing node {}",
                    link.node_id
                ));
                continue;
            };
            let Some(source_class) = source_value
                .as_object()
                .and_then(|source| source.get("class_type"))
                .and_then(Value::as_str)
            else {
                continue;
            };
            let Some(source_definition) = registry.definition(source_class) else {
                // The source node's own `unknown class_type` error already
                // covers this; Node skips the edge type check too.
                continue;
            };
            if link.slot < 0 || link.slot as usize >= source_definition.return_types.len() {
                errors.push(format!(
                    "node {id}.{input_name}: slot {} out of range for {source_class} (outputs={})",
                    link.slot,
                    source_definition.return_types.len()
                ));
                continue;
            }
            let from_type = source_definition.return_types[link.slot as usize];
            if !types_compatible(from_type, entry.ty) {
                errors.push(format!(
                    "node {id}.{input_name}: type mismatch {source_class}[{}]:{from_type} → {}",
                    link.slot, entry.ty
                ));
            }
        }

        walk_inputs(inputs_value, &mut |link| {
            if !graph.contains_key(&link.node_id) {
                errors.push(format!("node {id}: link to missing node {}", link.node_id));
            }
        });
    }

    let order = topo_sort(prompt);
    if order.is_none() {
        errors.push("graph contains a cycle".to_string());
    }
    if errors.is_empty() {
        ValidateWorkflowResult::success(order.unwrap_or_default())
    } else {
        ValidateWorkflowResult::failure(dedupe(errors))
    }
}

/// Kahn topological sort over a raw prompt value.
///
/// Preserves Node's determinism: the initial queue follows JS key order and a
/// node with several newly-ready successors enqueues them in adjacency order.
/// Returns `None` when the graph is cyclic.
pub fn topo_sort(prompt: &Value) -> Option<Vec<String>> {
    let graph = prompt.as_object()?;
    let ids: Vec<String> = js_ordered_keys(graph.keys()).into_iter().cloned().collect();
    let mut indegree: HashMap<String, usize> = HashMap::with_capacity(ids.len());
    let mut adjacency: HashMap<String, Vec<String>> = HashMap::with_capacity(ids.len());
    for id in &ids {
        indegree.insert(id.clone(), 0);
        adjacency.insert(id.clone(), Vec::new());
    }
    for id in &ids {
        for upstream in upstream_ids(graph, id) {
            if !indegree.contains_key(&upstream) {
                continue;
            }
            if let Some(successors) = adjacency.get_mut(&upstream) {
                successors.push(id.clone());
            }
            if let Some(count) = indegree.get_mut(id) {
                *count += 1;
            }
        }
    }

    let mut queue: VecDeque<String> = ids
        .iter()
        .filter(|id| indegree.get(*id) == Some(&0))
        .cloned()
        .collect();
    let mut order = Vec::with_capacity(ids.len());
    while let Some(id) = queue.pop_front() {
        if let Some(successors) = adjacency.get(&id) {
            for successor in successors {
                if let Some(count) = indegree.get_mut(successor) {
                    *count -= 1;
                    if *count == 0 {
                        queue.push_back(successor.clone());
                    }
                }
            }
        }
        order.push(id);
    }

    (order.len() == ids.len()).then_some(order)
}

fn upstream_ids(graph: &Map<String, Value>, node_id: &str) -> Vec<String> {
    let Some(node) = graph.get(node_id) else {
        return Vec::new();
    };
    let Some(inputs) = node.as_object().and_then(|node| node.get("inputs")) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    walk_inputs(inputs, &mut |link| {
        if seen.insert(link.node_id.clone()) {
            ids.push(link.node_id.clone());
        }
    });
    ids
}

fn dedupe(errors: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    errors
        .into_iter()
        .filter(|error| seen.insert(error.clone()))
        .collect()
}
