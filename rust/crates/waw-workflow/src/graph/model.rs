//! ComfyUI API-prompt model: nodes, `[nodeId, slot]` links, upstream
//! collection, and input resolution.
//!
//! Mirrors `services/agent-service/src/workflow/graph/types.ts`. JavaScript
//! object ordering is part of the observable behavior (integer-like keys are
//! enumerated in ascending numeric order before other keys), so all walkers
//! use [`js_ordered_keys`].

use std::collections::HashSet;
use std::ops::{Deref, DerefMut};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::GraphError;

/// Outputs produced so far, keyed by node id; each node returns an ordered
/// list of output slots (TS `Map<string, unknown[]>`).
pub type NodeOutputs = IndexMap<String, Vec<Value>>;

/// One `[nodeId, outputSlot]` edge reference.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkflowLink {
    /// Upstream node id.
    pub node_id: String,
    /// Upstream output slot. Kept signed so negative slots reach the same
    /// out-of-range branch as Node.
    pub slot: i64,
}

/// One node of a ComfyUI API prompt.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct WorkflowNode {
    /// Registered class type (the node kind key).
    pub class_type: String,
    /// Literal inputs or nested link references.
    #[serde(default)]
    pub inputs: IndexMap<String, Value>,
    /// Canvas metadata; passed through untouched.
    #[serde(rename = "_meta", default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<Value>,
}

/// `nodeId → node` map, preserving prompt order.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct WorkflowPrompt(pub IndexMap<String, WorkflowNode>);

impl WorkflowPrompt {
    /// Build an empty prompt.
    pub fn new() -> Self {
        Self::default()
    }

    /// Parse a prompt value after [`crate::graph::validate::validate_workflow_prompt`]
    /// has accepted it.
    ///
    /// Validation guarantees `class_type` is a non-empty string and `inputs`
    /// is an object, so this only fails if the caller skipped validation.
    pub fn from_value(value: Value) -> Result<Self, serde_json::Error> {
        serde_json::from_value(value)
    }
}

impl Deref for WorkflowPrompt {
    type Target = IndexMap<String, WorkflowNode>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl DerefMut for WorkflowPrompt {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.0
    }
}

impl From<IndexMap<String, WorkflowNode>> for WorkflowPrompt {
    fn from(nodes: IndexMap<String, WorkflowNode>) -> Self {
        Self(nodes)
    }
}

impl FromIterator<(String, WorkflowNode)> for WorkflowPrompt {
    fn from_iter<T: IntoIterator<Item = (String, WorkflowNode)>>(iter: T) -> Self {
        Self(iter.into_iter().collect())
    }
}

/// Interpret a JSON value as a ComfyUI link (`[string, integer]`).
///
/// Mirrors `isWorkflowLink`: the array must have exactly two elements, the
/// first a string, the second a JS integer (so `0` and `0.0` both count,
/// `0.5` does not). Node accepts negative integers here and rejects them in
/// the slot-range check.
pub fn workflow_link(value: &Value) -> Option<WorkflowLink> {
    let items = value.as_array()?;
    if items.len() != 2 {
        return None;
    }
    let node_id = items.first()?.as_str()?.to_owned();
    let slot = integral_slot(items.get(1)?)?;
    Some(WorkflowLink { node_id, slot })
}

/// Whether a JSON value is a ComfyUI link.
pub fn is_workflow_link(value: &Value) -> bool {
    workflow_link(value).is_some()
}

fn integral_slot(value: &Value) -> Option<i64> {
    if let Some(slot) = value.as_i64() {
        return Some(slot);
    }
    // JS numbers are f64 and `Number.isInteger(0.0)` is true, so accept
    // integral floats as well. JSON integers already took the branch above.
    let slot = value.as_f64()?;
    if slot.is_finite() && slot.fract() == 0.0 && slot >= i64::MIN as f64 && slot < i64::MAX as f64
    {
        Some(slot as i64)
    } else {
        None
    }
}

/// Recursively visit every link in an input value.
///
/// Link arrays are not descended into, matching `walkInputs` in
/// `graph/types.ts`: a link is an edge, not a container.
pub fn walk_inputs<F>(value: &Value, on_link: &mut F)
where
    F: FnMut(&WorkflowLink),
{
    if let Some(link) = workflow_link(value) {
        on_link(&link);
        return;
    }
    match value {
        Value::Array(items) => {
            for item in items {
                walk_inputs(item, on_link);
            }
        }
        Value::Object(map) => {
            for key in js_ordered_keys(map.keys()) {
                if let Some(item) = map.get(key) {
                    walk_inputs(item, on_link);
                }
            }
        }
        _ => {}
    }
}

/// Upstream node ids referenced by one node, deduplicated in first-encounter
/// order (TS `collectUpstreamIds`).
pub fn collect_upstream_ids(prompt: &WorkflowPrompt, node_id: &str) -> Vec<String> {
    let Some(node) = prompt.get(node_id) else {
        return Vec::new();
    };
    let mut ids = Vec::new();
    let mut seen = HashSet::new();
    for key in js_ordered_keys(node.inputs.keys()) {
        if let Some(value) = node.inputs.get(key) {
            walk_inputs(value, &mut |link| {
                if seen.insert(link.node_id.clone()) {
                    ids.push(link.node_id.clone());
                }
            });
        }
    }
    ids
}

/// Resolve links in every declared input against the outputs collected so
/// far, preserving input order. Literal values pass through untouched.
pub fn resolve_node_inputs(
    inputs: &IndexMap<String, Value>,
    outputs: &NodeOutputs,
) -> Result<IndexMap<String, Value>, GraphError> {
    let mut resolved = IndexMap::with_capacity(inputs.len());
    for key in js_ordered_keys(inputs.keys()) {
        if let Some(value) = inputs.get(key) {
            resolved.insert(key.clone(), resolve_input_value(value, outputs)?);
        }
    }
    Ok(resolved)
}

fn resolve_input_value(value: &Value, outputs: &NodeOutputs) -> Result<Value, GraphError> {
    if let Some(link) = workflow_link(value) {
        let Some(upstream) = outputs.get(&link.node_id) else {
            return Err(GraphError::MissingUpstreamOutputs {
                node_id: link.node_id,
            });
        };
        if link.slot < 0 || link.slot as usize >= upstream.len() {
            return Err(GraphError::SlotOutOfRange {
                node_id: link.node_id,
                slot: link.slot,
            });
        }
        return Ok(upstream[link.slot as usize].clone());
    }
    match value {
        Value::Array(items) => {
            let mut resolved = Vec::with_capacity(items.len());
            for item in items {
                resolved.push(resolve_input_value(item, outputs)?);
            }
            Ok(Value::Array(resolved))
        }
        Value::Object(map) => {
            let mut resolved = serde_json::Map::with_capacity(map.len());
            for key in js_ordered_keys(map.keys()) {
                if let Some(item) = map.get(key) {
                    resolved.insert(key.clone(), resolve_input_value(item, outputs)?);
                }
            }
            Ok(Value::Object(resolved))
        }
        other => Ok(other.clone()),
    }
}

/// Key order used by JavaScript object enumeration.
///
/// In JS, keys that are array indices (`0` … `2^32 - 2`, no leading zeroes)
/// come first in ascending numeric order, then the remaining keys in
/// insertion order. Node builds its node list with `Object.keys(prompt)`, so
/// this order drives both the topological order and validation error order.
pub(crate) fn js_ordered_keys<'a, I>(keys: I) -> Vec<&'a String>
where
    I: IntoIterator<Item = &'a String>,
{
    let mut indices: Vec<(&'a String, u32)> = Vec::new();
    let mut rest: Vec<&'a String> = Vec::new();
    for key in keys {
        match js_array_index(key) {
            Some(index) => indices.push((key, index)),
            None => rest.push(key),
        }
    }
    indices.sort_by_key(|(_, index)| *index);
    indices
        .into_iter()
        .map(|(key, _)| key)
        .chain(rest)
        .collect()
}

fn js_array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value: u64 = key.parse().ok()?;
    // Array indices stop at 2^32 - 2; 2^32 - 1 is a plain property name.
    if value < u32::MAX as u64 {
        Some(value as u32)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::{js_ordered_keys, workflow_link};
    use serde_json::{json, Map, Value};

    #[test]
    fn integer_like_keys_sort_numerically_before_named_keys() {
        let value: Value =
            serde_json::from_str(r#"{"10":1,"2":2,"01":3,"a":4,"1":5}"#).expect("valid object");
        let map: &Map<String, Value> = value.as_object().expect("object");
        let keys: Vec<&str> = js_ordered_keys(map.keys())
            .into_iter()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, vec!["1", "2", "10", "01", "a"]);
    }

    #[test]
    fn link_detection_accepts_js_integers_only() {
        assert_eq!(workflow_link(&json!(["1", 0])).map(|l| l.slot), Some(0));
        assert_eq!(workflow_link(&json!(["1", 0.0])).map(|l| l.slot), Some(0));
        assert_eq!(workflow_link(&json!(["1", -1])).map(|l| l.slot), Some(-1));
        assert!(workflow_link(&json!(["1", 0.5])).is_none());
        assert!(workflow_link(&json!(["1"])).is_none());
        assert!(workflow_link(&json!(["1", 0, 2])).is_none());
        assert!(workflow_link(&json!([1, 0])).is_none());
        assert!(workflow_link(&json!({"node": "1", "slot": 0})).is_none());
    }
}
