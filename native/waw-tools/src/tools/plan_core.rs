//! Pure TODO invariants for `cmd::plan::*`.
//!
//! Mirrors `packages/plan-core/src/invariants.ts`. No filesystem I/O lives
//! here; templates and summaries live in `plan_templates.rs`, and `plan.rs`
//! owns locking, atomic writes and tool entry points.

use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hasher};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use super::plan_templates::slugify;

pub const PLAN_OBJECTIVE_MAX: usize = 4_000;
pub const MAX_PLAN_DEPTH: usize = 2;

pub struct AddTodoInput {
    pub title: String,
    pub parent_id: Option<String>,
    pub kind: Option<String>,
    pub stage: Option<String>,
    pub must_complete: Option<bool>,
}

pub struct UpdateTodoInput {
    pub todo_id: String,
    pub title: Option<String>,
    pub status: Option<String>,
    pub stage: Option<String>,
}

pub struct PlanMutation {
    pub plan: Map<String, Value>,
    pub deleted: Option<usize>,
}

pub fn str_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

pub fn map_str<'a>(map: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    map.get(key).and_then(Value::as_str)
}

fn number_of(value: &Value, key: &str) -> f64 {
    value.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

pub fn is_closed(status: &str) -> bool {
    status == "completed" || status == "skipped"
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Prefix slice matching JS `String.prototype.slice(0, maxUtf16)` on valid UTF-8.
pub fn js_slice_prefix(text: &str, max_utf16: usize) -> String {
    let mut used = 0;
    let mut out = String::new();
    for ch in text.chars() {
        let units = ch.len_utf16();
        if used + units > max_utf16 {
            break;
        }
        out.push(ch);
        used += units;
    }
    out
}

pub fn random_hex(len: usize) -> String {
    let mut out = String::with_capacity(len);
    while out.len() < len {
        let mut hasher = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        hasher.write_u128(nanos);
        hasher.write_usize(out.len());
        let word = hasher.finish();
        out.push_str(&format!("{word:016x}"));
    }
    out.truncate(len);
    out
}

fn todo_kind(todo: &Value) -> &'static str {
    if str_of(todo, "kind") == Some("group") {
        "group"
    } else {
        "task"
    }
}

pub fn has_children(todos: &[Value], id: &str) -> bool {
    todos
        .iter()
        .any(|todo| str_of(todo, "parentId") == Some(id))
}

pub fn is_leaf(todos: &[Value], id: &str) -> bool {
    !has_children(todos, id)
}

fn children_of<'a>(todos: &'a [Value], parent_id: Option<&str>) -> Vec<&'a Value> {
    let mut children: Vec<&Value> = todos
        .iter()
        .filter(|todo| str_of(todo, "parentId") == parent_id)
        .collect();
    children.sort_by(|a, b| {
        number_of(a, "order")
            .partial_cmp(&number_of(b, "order"))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    children
}

fn todo_depth(todos: &[Value], todo: &Value) -> usize {
    let Some(start_id) = str_of(todo, "id") else {
        return 0;
    };
    let mut seen = HashSet::new();
    seen.insert(start_id.to_string());
    let mut depth = 0usize;
    let mut parent_id = str_of(todo, "parentId").map(str::to_string);
    while let Some(pid) = parent_id {
        if seen.contains(&pid) {
            return depth;
        }
        let Some(parent) = todos
            .iter()
            .find(|row| str_of(row, "id") == Some(pid.as_str()))
        else {
            return depth;
        };
        seen.insert(pid);
        depth += 1;
        parent_id = str_of(parent, "parentId").map(str::to_string);
        if depth > MAX_PLAN_DEPTH + 8 {
            return depth;
        }
    }
    depth
}

pub fn must_todos(todos: &[Value]) -> Vec<&Value> {
    let mut must: Vec<&Value> = todos
        .iter()
        .filter(|todo| todo.get("mustComplete").and_then(Value::as_bool) == Some(true))
        .filter(|todo| {
            str_of(todo, "id")
                .map(|id| is_leaf(todos, id))
                .unwrap_or(false)
        })
        .collect();
    must.sort_by(|a, b| {
        number_of(a, "order")
            .partial_cmp(&number_of(b, "order"))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    must
}

fn renumber(todos: Vec<Value>) -> Vec<Value> {
    let mut indexed: Vec<(usize, f64)> = todos
        .iter()
        .enumerate()
        .map(|(i, todo)| (i, number_of(todo, "order")))
        .collect();
    indexed.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut order_by_index = vec![0i64; todos.len()];
    for (rank, (orig_idx, _)) in indexed.into_iter().enumerate() {
        order_by_index[orig_idx] = (rank + 1) as i64;
    }
    todos
        .into_iter()
        .enumerate()
        .map(|(idx, mut todo)| {
            let order = order_by_index[idx];
            if let Some(obj) = todo.as_object_mut() {
                let title = obj
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                obj.insert("order".to_string(), json!(order));
                obj.insert(
                    "detailAnchor".to_string(),
                    json!(slugify(&format!("{order}-{title}"))),
                );
            }
            todo
        })
        .collect()
}

fn rollup_groups(todos: Vec<Value>) -> Vec<Value> {
    let mut status_by_id: HashMap<String, String> = HashMap::new();
    for todo in &todos {
        if let (Some(id), Some(status)) = (str_of(todo, "id"), str_of(todo, "status")) {
            status_by_id.insert(id.to_string(), status.to_string());
        }
    }
    let mut order_by_depth: Vec<(usize, usize)> = todos
        .iter()
        .enumerate()
        .map(|(idx, todo)| (idx, todo_depth(&todos, todo)))
        .collect();
    order_by_depth.sort_by(|a, b| b.1.cmp(&a.1));

    for (idx, _) in order_by_depth {
        let todo = &todos[idx];
        let Some(id) = str_of(todo, "id") else {
            continue;
        };
        if todo_kind(todo) != "group" && !has_children(&todos, id) {
            continue;
        }
        let children = children_of(&todos, Some(id));
        if children.is_empty() {
            status_by_id.insert(id.to_string(), "pending".to_string());
            continue;
        }
        let all_closed = children.iter().all(|child| {
            let status = str_of(child, "id")
                .and_then(|cid| status_by_id.get(cid).map(String::as_str))
                .or_else(|| str_of(child, "status"))
                .unwrap_or("");
            is_closed(status)
        });
        status_by_id.insert(
            id.to_string(),
            if all_closed { "completed" } else { "pending" }.to_string(),
        );
    }

    todos
        .into_iter()
        .map(|mut todo| {
            if let Some(id) = str_of(&todo, "id").map(str::to_string) {
                if let Some(next_status) = status_by_id.get(&id) {
                    if str_of(&todo, "status") != Some(next_status.as_str()) {
                        if let Some(obj) = todo.as_object_mut() {
                            obj.insert("status".to_string(), json!(next_status));
                        }
                    }
                }
            }
            todo
        })
        .collect()
}

fn ensure_current(todos: Vec<Value>) -> Vec<Value> {
    let leaves: HashSet<String> = todos
        .iter()
        .filter_map(|todo| {
            let id = str_of(todo, "id")?;
            if is_leaf(&todos, id) {
                Some(id.to_string())
            } else {
                None
            }
        })
        .collect();

    let mut next: Vec<Value> = todos
        .into_iter()
        .map(|mut todo| {
            let is_leaf_row = str_of(&todo, "id")
                .map(|id| leaves.contains(id))
                .unwrap_or(false);
            if !is_leaf_row && str_of(&todo, "status") == Some("in_progress") {
                if let Some(obj) = todo.as_object_mut() {
                    obj.insert("status".to_string(), json!("pending"));
                }
            }
            todo
        })
        .collect();

    let has_current = next.iter().any(|todo| {
        str_of(todo, "id")
            .map(|id| leaves.contains(id))
            .unwrap_or(false)
            && str_of(todo, "status") == Some("in_progress")
    });
    if has_current {
        return next;
    }

    let mut candidates: Vec<(usize, f64)> = next
        .iter()
        .enumerate()
        .filter(|(_, todo)| {
            str_of(todo, "id")
                .map(|id| leaves.contains(id))
                .unwrap_or(false)
                && todo.get("mustComplete").and_then(Value::as_bool) == Some(true)
                && str_of(todo, "status") == Some("pending")
        })
        .map(|(idx, todo)| (idx, number_of(todo, "order")))
        .collect();
    candidates.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));
    if let Some((best_idx, _)) = candidates.first().copied() {
        if let Some(obj) = next[best_idx].as_object_mut() {
            obj.insert("status".to_string(), json!("in_progress"));
        }
    }
    next
}

pub fn normalize_plan(mut plan: Map<String, Value>) -> Map<String, Value> {
    let todos = plan
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let normalized = ensure_current(rollup_groups(todos));
    plan.insert("todos".to_string(), Value::Array(normalized));
    plan
}

fn new_todo_id(todos: &[Value]) -> String {
    for _ in 0..8 {
        let id = format!("t{}", random_hex(8));
        if !todos
            .iter()
            .any(|todo| str_of(todo, "id") == Some(id.as_str()))
        {
            return id;
        }
    }
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("t{millis:x}")
}

pub fn add_todo(plan: Map<String, Value>, input: AddTodoInput) -> Result<PlanMutation, String> {
    if map_str(&plan, "status") == Some("cleared") {
        return Err("plan is cleared".to_string());
    }
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("title required".to_string());
    }
    let existing = plan
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let parent_stage = if let Some(pid) = input.parent_id.as_deref() {
        let Some(parent) = existing.iter().find(|todo| str_of(todo, "id") == Some(pid)) else {
            return Err("parent todo not found".to_string());
        };
        if todo_depth(&existing, parent) + 1 > MAX_PLAN_DEPTH {
            return Err(format!(
                "plan nesting is limited to {} levels",
                MAX_PLAN_DEPTH + 1
            ));
        }
        str_of(parent, "stage").map(str::to_string)
    } else {
        None
    };

    let kind = if input.kind.as_deref() == Some("group") {
        "group"
    } else {
        "task"
    };
    let stage = input.stage.or(parent_stage);
    let max_order = existing
        .iter()
        .map(|todo| number_of(todo, "order") as i64)
        .fold(0i64, i64::max);
    let order = max_order + 1;

    let mut new_row = Map::new();
    new_row.insert("id".to_string(), json!(new_todo_id(&existing)));
    new_row.insert("order".to_string(), json!(order));
    new_row.insert("title".to_string(), json!(title));
    new_row.insert(
        "mustComplete".to_string(),
        json!(input.must_complete.unwrap_or(true)),
    );
    new_row.insert("status".to_string(), json!("pending"));
    new_row.insert("scaffoldStep".to_string(), json!("manual"));
    new_row.insert(
        "detailAnchor".to_string(),
        json!(slugify(&format!("{order}-{title}"))),
    );
    if let Some(stage) = stage {
        new_row.insert("stage".to_string(), json!(stage));
    }
    if let Some(pid) = input.parent_id.as_deref() {
        new_row.insert("parentId".to_string(), json!(pid));
    }
    if kind == "group" {
        new_row.insert("kind".to_string(), json!("group"));
    }

    let mut todos: Vec<Value> = existing
        .into_iter()
        .map(|mut row| {
            if let Some(pid) = input.parent_id.as_deref() {
                if str_of(&row, "id") == Some(pid) && todo_kind(&row) != "group" {
                    if let Some(obj) = row.as_object_mut() {
                        obj.insert("kind".to_string(), json!("group"));
                    }
                }
            }
            row
        })
        .collect();
    todos.push(Value::Object(new_row));

    let mut next = plan;
    if map_str(&next, "status") == Some("done") {
        next.insert("status".to_string(), json!("active"));
    }
    next.insert("todos".to_string(), Value::Array(todos));
    Ok(PlanMutation {
        plan: normalize_plan(next),
        deleted: None,
    })
}

pub fn update_todo(
    plan: Map<String, Value>,
    input: UpdateTodoInput,
) -> Result<PlanMutation, String> {
    if map_str(&plan, "status") == Some("cleared") {
        return Err("plan is cleared".to_string());
    }
    let existing = plan
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let Some(target_idx) = existing
        .iter()
        .position(|todo| str_of(todo, "id") == Some(input.todo_id.as_str()))
    else {
        return Err("plan todo not found".to_string());
    };
    if input.title.is_none() && input.status.is_none() && input.stage.is_none() {
        return Err("provide title, status and/or stage".to_string());
    }

    let target_is_leaf = is_leaf(&existing, &input.todo_id);
    if input.status.as_deref() == Some("in_progress") && !target_is_leaf {
        return Err("a plan group cannot be current; work on its children".to_string());
    }
    if matches!(
        input.status.as_deref(),
        Some("completed") | Some("skipped")
    ) && !target_is_leaf
    {
        return Err("close the child todos first".to_string());
    }

    let trimmed_title = input.title.as_deref().map(str::trim);
    if let Some(t) = trimmed_title {
        if t.is_empty() {
            return Err("title required".to_string());
        }
    }

    let mut todos: Vec<Value> = existing
        .into_iter()
        .enumerate()
        .map(|(idx, mut todo)| {
            if idx != target_idx {
                if input.status.as_deref() == Some("in_progress")
                    && str_of(&todo, "status") == Some("in_progress")
                {
                    if let Some(obj) = todo.as_object_mut() {
                        obj.insert("status".to_string(), json!("pending"));
                    }
                }
                return todo;
            }
            if let Some(obj) = todo.as_object_mut() {
                if let Some(t) = trimmed_title {
                    let order = obj
                        .get("order")
                        .and_then(Value::as_i64)
                        .or_else(|| obj.get("order").and_then(Value::as_f64).map(|n| n as i64))
                        .unwrap_or(0);
                    obj.insert("title".to_string(), json!(t));
                    obj.insert(
                        "detailAnchor".to_string(),
                        json!(slugify(&format!("{order}-{t}"))),
                    );
                }
                if let Some(status) = input.status.as_deref() {
                    obj.insert("status".to_string(), json!(status));
                }
                if let Some(stage) = input.stage.as_deref() {
                    obj.insert("stage".to_string(), json!(stage));
                }
            }
            todo
        })
        .collect();

    todos = ensure_current(todos);
    let mut next = plan;
    next.insert("todos".to_string(), Value::Array(todos));
    Ok(PlanMutation {
        plan: normalize_plan(next),
        deleted: None,
    })
}

pub fn delete_todo(plan: Map<String, Value>, todo_id: &str) -> Result<PlanMutation, String> {
    if map_str(&plan, "status") == Some("cleared") {
        return Err("plan is cleared".to_string());
    }
    let existing = plan
        .get("todos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !existing
        .iter()
        .any(|todo| str_of(todo, "id") == Some(todo_id))
    {
        return Err("plan todo not found".to_string());
    }

    let mut removed = HashSet::new();
    removed.insert(todo_id.to_string());
    let mut changed = true;
    while changed {
        changed = false;
        for todo in &existing {
            if let (Some(pid), Some(id)) = (str_of(todo, "parentId"), str_of(todo, "id")) {
                if removed.contains(pid) && !removed.contains(id) {
                    removed.insert(id.to_string());
                    changed = true;
                }
            }
        }
    }

    let deleted = removed.len();
    let kept: Vec<Value> = existing
        .into_iter()
        .filter(|todo| {
            str_of(todo, "id")
                .map(|id| !removed.contains(id))
                .unwrap_or(true)
        })
        .collect();
    let todos = renumber(kept);
    let mut next = plan;
    next.insert("todos".to_string(), Value::Array(todos));
    Ok(PlanMutation {
        plan: normalize_plan(next),
        deleted: Some(deleted),
    })
}

pub fn set_plan_status(mut plan: Map<String, Value>, status: &str) -> Map<String, Value> {
    plan.insert("status".to_string(), json!(status));
    if status == "cleared" {
        plan
    } else {
        normalize_plan(plan)
    }
}
