//! `cmd::plan::get` — the one-line plan summary the model sees between turns.
//!
//! The plan file is authoritative and lives at
//! `<workspace>/.waw/plans/<sessionKey>.json`; the Plan UI and the host write it
//! through the TS service. This module only reads, so it can be migrated without
//! taking over the mutation queue, snapshots or `plan_updated` events.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::result::ToolResult;

const HINT: &str = "Work only on currentTodo. Mark it completed via cmd::plan::update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.";

fn session_key(id: Option<&str>) -> &str {
    match id {
        Some(value)
            if !value.is_empty()
                && value.len() <= 64
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
        {
            value
        }
        _ => "current",
    }
}

fn str_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn number_of(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

fn is_closed(status: &str) -> bool {
    status == "completed" || status == "skipped"
}

fn is_leaf(todos: &[Value], id: &str) -> bool {
    !todos
        .iter()
        .any(|todo| str_of(todo, "parentId") == Some(id))
}

/// `STAGE_BY_SCAFFOLD` from shared-types. A plan written by another surface may
/// carry no `stage`; the scaffold is then the only correct source.
fn stage_by_scaffold(step: &str) -> &'static str {
    match step {
        "gather-requirements"
        | "freeze-decisions"
        | "frame"
        | "clarify-scope"
        | "blast-radius"
        | "write-plan"
        | "specify"
        | "clarify"
        | "spec-plan"
        | "spec-tasks"
        | "spec-analyze"
        | "reproduce"
        | "hypothesize"
        | "evidence" => "locate",
        "write-principles" | "scaffold-dirs" | "logging-baseline" | "change" | "implement"
        | "observability" | "spec-implement" | "fix" => "implement",
        "verify" | "test-verify" | "docs-sync" | "rollback" | "spec-verify" | "regression"
        | "postmortem" => "verify",
        _ => "locate",
    }
}

fn stage_skill(stage: &str, scaffold: &str) -> &'static str {
    match scaffold {
        "frame" => "waw-plan-frame",
        "specify" => "waw-spec-specify",
        "clarify" => "waw-spec-clarify",
        "spec-plan" => "waw-spec-plan",
        "spec-tasks" => "waw-spec-tasks",
        "spec-analyze" => "waw-spec-analyze",
        "spec-implement" => "waw-spec-implement",
        "spec-verify" => "waw-spec-verify",
        _ => match stage {
            "implement" => "waw-stage-implement",
            "verify" => "waw-stage-verify",
            _ => "waw-stage-locate",
        },
    }
}

fn summary(plan: Option<&Value>) -> Value {
    let Some(plan) = plan else {
        return json!({ "plan": null });
    };
    let empty = Vec::new();
    let todos = plan
        .get("todos")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    // `mustTodos`: must-complete leaves, ordered. A group (or any task with a
    // child) is not progress the model may close, so it never becomes current.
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
            .unwrap_or(0.0)
            .partial_cmp(&number_of(b, "order").unwrap_or(0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let done = must
        .iter()
        .filter(|todo| str_of(todo, "status").map(is_closed).unwrap_or(false))
        .count();
    let current = must
        .iter()
        .find(|todo| str_of(todo, "status") == Some("in_progress"))
        .copied();

    let mut plan_out = Map::new();
    plan_out.insert(
        "id".to_string(),
        plan.get("id").cloned().unwrap_or(Value::Null),
    );
    plan_out.insert(
        "kind".to_string(),
        plan.get("kind").cloned().unwrap_or(Value::Null),
    );
    plan_out.insert(
        "weight".to_string(),
        plan.get("weight")
            .and_then(Value::as_str)
            .map_or_else(|| json!("standard"), |weight| json!(weight)),
    );
    plan_out.insert(
        "title".to_string(),
        plan.get("title").cloned().unwrap_or(Value::Null),
    );
    plan_out.insert(
        "status".to_string(),
        plan.get("status").cloned().unwrap_or(Value::Null),
    );
    plan_out.insert(
        "mustCompleteProgress".to_string(),
        json!(format!("{done}/{}", must.len())),
    );
    plan_out.insert(
        "currentTodo".to_string(),
        current
            .map(|todo| {
                let scaffold = str_of(todo, "scaffoldStep").unwrap_or("");
                let stage = str_of(todo, "stage")
                    .filter(|stage| matches!(*stage, "locate" | "implement" | "verify"))
                    .unwrap_or_else(|| stage_by_scaffold(scaffold));
                let mut row = Map::new();
                if let Some(value) = todo.get("id") {
                    row.insert("id".to_string(), value.clone());
                }
                if let Some(value) = todo.get("order") {
                    row.insert("order".to_string(), value.clone());
                }
                if let Some(value) = todo.get("title") {
                    row.insert("title".to_string(), value.clone());
                }
                if let Some(value) = todo.get("status") {
                    row.insert("status".to_string(), value.clone());
                }
                if !scaffold.is_empty() {
                    row.insert("scaffoldStep".to_string(), json!(scaffold));
                }
                // `detailAnchor` is optional in the schema; an absent key must
                // stay absent in the serialized result, not become null.
                if let Some(value) = todo.get("detailAnchor").filter(|value| !value.is_null()) {
                    row.insert("detailAnchor".to_string(), value.clone());
                }
                row.insert("stage".to_string(), json!(stage));
                row.insert("skill".to_string(), json!(stage_skill(stage, scaffold)));
                Value::Object(row)
            })
            .unwrap_or(Value::Null),
    );
    plan_out.insert(
        "planDir".to_string(),
        plan.get("planDir").cloned().unwrap_or(Value::Null),
    );
    plan_out.insert("hint".to_string(), json!(HINT));
    json!({ "plan": Value::Object(plan_out) })
}

fn read_plan(workspace: &Path, session: Option<&str>) -> Option<Value> {
    let relative = format!(".waw/plans/{}.json", session_key(session));
    let file = super::fs::resolve_against_root(workspace, &relative).ok()?;
    let text = fs::read_to_string(file).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    if str_of(&value, "status") == Some("cleared") {
        None
    } else {
        Some(value)
    }
}

pub fn get(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    ToolResult::json(&summary(read_plan(workspace, session).as_ref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_reports_the_in_progress_leaf_and_its_stage_book() {
        let plan = json!({
            "id": "p1",
            "kind": "feature",
            "title": "Ship it",
            "status": "active",
            "planDir": ".waw/plans/p1",
            "todos": [
                { "id": "t1", "order": 1, "title": "group", "mustComplete": true, "status": "pending", "scaffoldStep": "write-plan" },
                { "id": "t2", "order": 2, "parentId": "t1", "title": "read", "mustComplete": true, "status": "completed", "scaffoldStep": "spec-plan" },
                { "id": "t3", "order": 3, "title": "fix", "mustComplete": true, "status": "in_progress", "scaffoldStep": "fix", "detailAnchor": "src/a.ts:1" }
            ]
        });
        let out = summary(Some(&plan));
        assert_eq!(out["plan"]["mustCompleteProgress"], "1/2");
        assert_eq!(out["plan"]["currentTodo"]["id"], "t3");
        assert_eq!(out["plan"]["currentTodo"]["stage"], "implement");
        assert_eq!(out["plan"]["currentTodo"]["skill"], "waw-stage-implement");
    }

    #[test]
    fn cleared_plans_are_null() {
        assert_eq!(summary(None), json!({ "plan": null }));
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_plan_file_symlinked_outside_the_workspace() {
        use std::os::unix::fs::symlink;

        let root = std::env::temp_dir().join(format!("waw-plan-root-{}", std::process::id()));
        let outside = std::env::temp_dir().join(format!("waw-plan-outside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
        fs::create_dir_all(root.join(".waw/plans")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let secret = outside.join("s1.json");
        fs::write(&secret, r#"{"id":"p1","status":"active","todos":[]}"#).unwrap();
        symlink(&secret, root.join(".waw/plans/s1.json")).unwrap();
        let result = get(&json!({ "__sessionId": "s1" }), &root);
        let body = serde_json::to_value(&result).unwrap();
        let text = body["content"][0]["text"].as_str().unwrap();
        assert_eq!(text, "{\n  \"plan\": null\n}");
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }
}
