//! `cmd::plan::*` — session TODO plan storage and execution layer.
//!
//! The authoritative plan file lives at `<workspace>/.waw/plans/<sessionKey>.json`,
//! with atomic mirrors at `<workspace>/<planDir>/{meta,todos}.json`. Tool
//! definitions, descriptions, schemas, `plan_updated` events and configDir
//! snapshots remain in TS (`tui/src/plugins/plan/` + `desktop/register.ts`).

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Map, Value};

use super::file_atomic::{scoped_lock, write_json_atomic, CrossProcessLock};

use super::plan_core::{
    add_todo as mutate_add_todo, delete_todo as mutate_delete_todo, is_closed, js_slice_prefix,
    map_str, must_todos, random_hex, set_plan_status, str_of, update_todo as mutate_update_todo,
    utf16_len, AddTodoInput, UpdateTodoInput, PLAN_OBJECTIVE_MAX,
};
use super::plan_templates::{
    build_template_todos, infer_plan_kind, summary, summary_plan_value, TemplateRow,
};
use super::result::{arg_string, ToolResult};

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

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

fn plan_file_path(workspace: &Path, session: Option<&str>) -> Result<PathBuf, String> {
    let relative = format!(".waw/plans/{}.json", session_key(session));
    super::fs::resolve_against_root(workspace, &relative)
}

fn plan_lock_path(workspace: &Path, session: Option<&str>) -> Result<PathBuf, String> {
    let relative = format!(".waw/plans/{}.lock", session_key(session));
    super::fs::resolve_against_root(workspace, &relative)
}

fn acquire_cross_lock(workspace: &Path, session: Option<&str>) -> Result<CrossProcessLock, String> {
    let lock_path = plan_lock_path(workspace, session)?;
    CrossProcessLock::acquire(&lock_path)
}

fn is_safe_plan_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn fence_plan_dir(workspace: &Path, raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.trim().is_empty() || raw.contains('\0') {
        return Err("planDir must not be empty".to_string());
    }
    let bytes = raw.as_bytes();
    if raw.starts_with("\\\\")
        || raw.starts_with('/')
        || raw.starts_with('\\')
        || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
    {
        return Err(format!("invalid planDir (escapes workspace): {raw}"));
    }
    let normalized = raw.replace('\\', "/");
    let segments: Vec<&str> = normalized.split('/').collect();
    if segments.iter().any(|seg| *seg == "..") {
        return Err(format!("invalid planDir (parent traversal): {raw}"));
    }
    let candidate = Path::new(raw);
    if candidate.is_absolute() || candidate.has_root() {
        return Err(format!("invalid planDir (absolute path): {raw}"));
    }
    for component in candidate.components() {
        match component {
            Component::ParentDir | Component::Prefix(_) | Component::RootDir => {
                return Err(format!("invalid planDir (escapes workspace): {raw}"));
            }
            Component::CurDir | Component::Normal(_) => {}
        }
    }
    if segments.len() != 3
        || segments[0] != ".waw"
        || segments[1] != "plans"
        || !is_safe_plan_id(segments[2])
    {
        return Err(format!(
            "invalid planDir (must match .waw/plans/<id>): {raw}"
        ));
    }
    super::path_fence::reject_symlink_target(&workspace.join(".waw"))?;
    super::path_fence::reject_symlink_target(&workspace.join(".waw").join("plans"))?;
    let dir = super::fs::resolve_against_root(workspace, &normalized)?;
    super::path_fence::reject_symlink_target(&dir)?;
    if let Ok(meta) = fs::symlink_metadata(&dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(format!(
                "invalid planDir (not a regular directory): {}",
                dir.display()
            ));
        }
    }
    super::path_fence::reject_symlink_target(&dir.join("meta.json"))?;
    super::path_fence::reject_symlink_target(&dir.join("todos.json"))?;
    Ok(dir)
}

fn quarantine_file(file: &Path) {
    let target = PathBuf::from(format!("{}.corrupt-{}", file.display(), now_millis()));
    let delays: &[u64] = if cfg!(windows) {
        &[20, 40, 80, 160]
    } else {
        &[]
    };
    let mut attempt = 0;
    loop {
        match fs::rename(file, &target) {
            Ok(()) => return,
            Err(err) => {
                let retryable = cfg!(windows)
                    && (err.kind() == std::io::ErrorKind::PermissionDenied
                        || matches!(err.raw_os_error(), Some(5 | 32 | 33)));
                if !retryable {
                    return;
                }
                let Some(delay) = delays.get(attempt) else {
                    return;
                };
                std::thread::sleep(std::time::Duration::from_millis(*delay));
                attempt += 1;
            }
        }
    }
}

fn read_plan_map(workspace: &Path, session: Option<&str>, quarantine: bool) -> Option<Map<String, Value>> {
    let file = plan_file_path(workspace, session).ok()?;
    let text = fs::read_to_string(&file).ok()?;
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(map)) => Some(map),
        Ok(_) => None,
        Err(_) => {
            if quarantine {
                quarantine_file(&file);
            }
            None
        }
    }
}

fn read_active_plan(workspace: &Path, session: Option<&str>) -> Option<Map<String, Value>> {
    let map = read_plan_map(workspace, session, true)?;
    if map_str(&map, "status") == Some("cleared") {
        None
    } else {
        Some(map)
    }
}

fn write_plan(
    workspace: &Path,
    session: Option<&str>,
    plan: &mut Map<String, Value>,
) -> Result<(), String> {
    let plan_dir_raw = map_str(plan, "planDir")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "planDir must not be empty".to_string())?;
    let dir = fence_plan_dir(workspace, plan_dir_raw)?;
    let updated_at = now_iso();
    plan.insert("updatedAt".to_string(), json!(updated_at));
    let file = plan_file_path(workspace, session)?;

    let mut meta = Map::new();
    meta.insert(
        "id".to_string(),
        plan.get("id").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "sessionId".to_string(),
        plan.get("sessionId").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "kind".to_string(),
        plan.get("kind").cloned().unwrap_or(Value::Null),
    );
    if let Some(weight) = plan.get("weight").and_then(Value::as_str) {
        if !weight.is_empty() {
            meta.insert("weight".to_string(), json!(weight));
        }
    }
    meta.insert(
        "title".to_string(),
        plan.get("title").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "objective".to_string(),
        plan.get("objective").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "status".to_string(),
        plan.get("status").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "createdAt".to_string(),
        plan.get("createdAt").cloned().unwrap_or(Value::Null),
    );
    meta.insert(
        "updatedAt".to_string(),
        plan.get("updatedAt").cloned().unwrap_or(Value::Null),
    );
    // Write mirrors before committing the authoritative session file so a
    // mirror write failure never leaves the session file out of sync.
    write_json_atomic(&dir.join("meta.json"), &Value::Object(meta))?;
    let todos = plan
        .get("todos")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    write_json_atomic(&dir.join("todos.json"), &todos)?;

    let plan_value = Value::Object(plan.clone());
    write_json_atomic(&file, &plan_value)?;
    Ok(())
}

fn json_err(message: impl Into<String>) -> ToolResult {
    ToolResult::json_error(&json!({ "error": message.into() }))
}

fn ok_with_summary(plan: &Map<String, Value>, extra: Option<(&str, Value)>) -> ToolResult {
    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    out.insert(
        "plan".to_string(),
        summary_plan_value(&Value::Object(plan.clone())),
    );
    if let Some((key, value)) = extra {
        out.insert(key.to_string(), value);
    }
    ToolResult::json(&Value::Object(out))
}

fn parse_feature_steps(args: &Value) -> Option<Vec<TemplateRow>> {
    let items = args.get("__featureSteps")?.as_array()?;
    let mut rows = Vec::with_capacity(items.len());
    for item in items {
        let scaffold_step = str_of(item, "scaffoldStep")?.to_string();
        let title = str_of(item, "title")?.to_string();
        let stage = str_of(item, "stage")?.to_string();
        rows.push(TemplateRow {
            scaffold_step,
            title,
            stage,
        });
    }
    if rows.is_empty() {
        None
    } else {
        Some(rows)
    }
}

pub fn get(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let file = match plan_file_path(workspace, session) {
        Ok(path) => path,
        Err(_) => return ToolResult::json(&summary(None)),
    };
    if !file.exists() {
        return ToolResult::json(&summary(None));
    }
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };
    let plan = read_plan_map(workspace, session, true)
        .filter(|map| map_str(map, "status") != Some("cleared"))
        .map(Value::Object);
    ToolResult::json(&summary(plan.as_ref()))
}

pub fn create(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let objective = arg_string(args, "objective").trim().to_string();
    if objective.is_empty() {
        return json_err("plan objective must not be empty");
    }
    if utf16_len(&objective) > PLAN_OBJECTIVE_MAX {
        return json_err(format!(
            "plan objective must be at most {PLAN_OBJECTIVE_MAX} characters"
        ));
    }

    let kind_raw = arg_string(args, "kind");
    let kind = match kind_raw.as_str() {
        "project" | "feature" | "problem" => kind_raw.as_str(),
        _ => infer_plan_kind(&objective),
    };
    let weight_raw = arg_string(args, "weight");
    let weight = match weight_raw.as_str() {
        "quick" | "standard" | "deep" => weight_raw.as_str(),
        _ => "standard",
    };
    let title_raw = arg_string(args, "title");
    let title_trimmed = title_raw.trim();
    let title = if title_trimmed.is_empty() {
        js_slice_prefix(&objective, 80)
    } else {
        title_trimmed.to_string()
    };

    let feature_steps = parse_feature_steps(args);
    let id = random_hex(16);
    let now = now_iso();
    let plan_dir = format!(".waw/plans/{id}");

    let mut plan = Map::new();
    plan.insert("id".to_string(), json!(id));
    plan.insert("sessionId".to_string(), json!(session_key(session)));
    plan.insert("kind".to_string(), json!(kind));
    plan.insert("weight".to_string(), json!(weight));
    plan.insert("title".to_string(), json!(title));
    plan.insert("objective".to_string(), json!(objective));
    plan.insert("status".to_string(), json!("active"));
    plan.insert(
        "todos".to_string(),
        Value::Array(build_template_todos(kind, weight, feature_steps.as_deref())),
    );
    plan.insert("planDir".to_string(), json!(plan_dir));
    plan.insert("createdAt".to_string(), json!(now.clone()));
    plan.insert("updatedAt".to_string(), json!(now));

    if let Err(error) = write_plan(workspace, session, &mut plan) {
        return json_err(error);
    }
    ok_with_summary(&plan, Some(("created", json!(true))))
}

pub fn add_todo(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let title = arg_string(args, "title").trim().to_string();
    let parent_raw = arg_string(args, "parentId");
    let parent_id = {
        let trimmed = parent_raw.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    };
    let kind = match args.get("kind").and_then(Value::as_str) {
        Some("group") => Some("group".to_string()),
        Some("task") => Some("task".to_string()),
        _ => None,
    };
    let stage_raw = arg_string(args, "stage");
    let stage = match stage_raw.as_str() {
        "locate" | "implement" | "verify" => Some(stage_raw),
        _ => None,
    };
    let must_complete = args.get("mustComplete").and_then(Value::as_bool);

    let Some(plan) = read_active_plan(workspace, session) else {
        return json_err("no active plan");
    };
    let mut mutated = match mutate_add_todo(
        plan,
        AddTodoInput {
            title,
            parent_id,
            kind,
            stage,
            must_complete,
        },
    ) {
        Ok(result) => result,
        Err(error) => return json_err(error),
    };
    if let Err(error) = write_plan(workspace, session, &mut mutated.plan) {
        return json_err(error);
    }
    ok_with_summary(&mutated.plan, Some(("added", json!(true))))
}

pub fn update_todo(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let todo_id = arg_string(args, "todoId").trim().to_string();
    if todo_id.is_empty() {
        return json_err("todoId required");
    }
    let title_raw = args
        .get("title")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string());
    let status = match args.get("status") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if s.is_empty() => None,
        Some(Value::String(s)) => match s.as_str() {
            "pending" | "in_progress" | "completed" | "skipped" => Some(s.clone()),
            other => {
                return json_err(format!(
                    "invalid todo status: {other} (use pending|in_progress|completed|skipped)"
                ));
            }
        },
        Some(other) => {
            let raw = match other {
                Value::Bool(b) => b.to_string(),
                Value::Number(n) => n.to_string(),
                _ => other.to_string(),
            };
            return json_err(format!(
                "invalid todo status: {raw} (use pending|in_progress|completed|skipped)"
            ));
        }
    };
    let stage_raw = arg_string(args, "stage");
    let stage = match stage_raw.as_str() {
        "locate" | "implement" | "verify" => Some(stage_raw),
        _ => None,
    };
    if title_raw.is_none() && status.is_none() && stage.is_none() {
        return json_err("provide title, status and/or stage");
    }

    let Some(plan) = read_active_plan(workspace, session) else {
        return json_err("no active plan");
    };
    let title = title_raw.filter(|s| !s.is_empty());
    let mut mutated = match mutate_update_todo(
        plan,
        UpdateTodoInput {
            todo_id,
            title,
            status,
            stage,
        },
    ) {
        Ok(result) => result,
        Err(error) => return json_err(error),
    };
    if let Err(error) = write_plan(workspace, session, &mut mutated.plan) {
        return json_err(error);
    }
    ok_with_summary(&mutated.plan, None)
}

pub fn delete_todo(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let todo_id = arg_string(args, "todoId").trim().to_string();
    if todo_id.is_empty() {
        return json_err("todoId required");
    }
    let Some(plan) = read_active_plan(workspace, session) else {
        return json_err("no active plan");
    };
    let mut mutated = match mutate_delete_todo(plan, &todo_id) {
        Ok(result) => result,
        Err(error) => return json_err(error),
    };
    if let Err(error) = write_plan(workspace, session, &mut mutated.plan) {
        return json_err(error);
    }
    ok_with_summary(
        &mutated.plan,
        mutated.deleted.map(|count| ("deleted", json!(count))),
    )
}

pub fn update(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let status = arg_string(args, "status");
    if status != "done" && status != "active" {
        return json_err("status must be \"done\" or \"active\"");
    }
    let Some(plan) = read_active_plan(workspace, session) else {
        return json_err("no active plan");
    };
    if status == "done" {
        let empty = Vec::new();
        let todos = plan
            .get("todos")
            .and_then(Value::as_array)
            .unwrap_or(&empty);
        let open: Vec<Value> = must_todos(todos)
            .into_iter()
            .filter(|todo| !str_of(todo, "status").map(is_closed).unwrap_or(false))
            .map(|todo| {
                let mut row = Map::new();
                row.insert(
                    "id".to_string(),
                    todo.get("id").cloned().unwrap_or(Value::Null),
                );
                row.insert(
                    "title".to_string(),
                    todo.get("title").cloned().unwrap_or(Value::Null),
                );
                row.insert(
                    "status".to_string(),
                    todo.get("status").cloned().unwrap_or(Value::Null),
                );
                Value::Object(row)
            })
            .collect();
        if !open.is_empty() {
            let mut err = Map::new();
            err.insert(
                "error".to_string(),
                json!(format!(
                    "{} must-complete todo(s) are still open; close or skip them before ending the plan",
                    open.len()
                )),
            );
            err.insert("openTodos".to_string(), Value::Array(open));
            return ToolResult::json_error(&Value::Object(err));
        }
    }

    let mut next = set_plan_status(plan, &status);
    if let Err(error) = write_plan(workspace, session, &mut next) {
        return json_err(error);
    }
    ok_with_summary(&next, Some(("ended", json!(status == "done"))))
}

pub fn clear(args: &Value, workspace: &Path) -> ToolResult {
    let session = str_of(args, "__sessionId");
    let lock = scoped_lock("plan", workspace, session_key(session));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = match acquire_cross_lock(workspace, session) {
        Ok(lock) => lock,
        Err(error) => return json_err(error),
    };

    let mut cleared = false;
    if let Some(mut plan) = read_plan_map(workspace, session, true) {
        if map_str(&plan, "status") != Some("cleared") {
            plan.insert("status".to_string(), json!("cleared"));
            if let Err(error) = write_plan(workspace, session, &mut plan) {
                return json_err(error);
            }
            cleared = true;
        }
    }
    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    out.insert("plan".to_string(), Value::Null);
    out.insert("cleared".to_string(), json!(cleared));
    ToolResult::json(&Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_result(result: &ToolResult) -> (Value, bool) {
        let body = serde_json::to_value(result).unwrap();
        let text = body["content"][0]["text"].as_str().unwrap();
        let is_err = body["isError"].as_bool().unwrap_or(false);
        (serde_json::from_str(text).unwrap(), is_err)
    }

    fn temp_workspace(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "waw-plan-{tag}-{}-{}",
            std::process::id(),
            random_hex(6)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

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

    #[test]
    fn lifecycle_create_advance_close_reopen_clear() {
        let root = temp_workspace("lifecycle");
        let (created, err) = parse_result(&create(
            &json!({ "__sessionId": "s1", "objective": "Fix login bug", "weight": "quick" }),
            &root,
        ));
        assert!(!err);
        assert_eq!(created["ok"], true);
        assert_eq!(created["created"], true);
        assert_eq!(created["plan"]["kind"], "problem");
        assert_eq!(created["plan"]["weight"], "quick");
        assert_eq!(created["plan"]["mustCompleteProgress"], "0/3");
        assert_eq!(created["plan"]["currentTodo"]["id"], "t1");

        // Mirror files exist alongside session file.
        let plan_dir = created["plan"]["planDir"].as_str().unwrap();
        assert!(root.join(plan_dir).join("meta.json").is_file());
        assert!(root.join(plan_dir).join("todos.json").is_file());

        // Cannot close while open todos remain.
        let (blocked, err) = parse_result(&update(
            &json!({ "__sessionId": "s1", "status": "done" }),
            &root,
        ));
        assert!(err);
        assert_eq!(blocked["openTodos"].as_array().unwrap().len(), 3);

        // Advance through all three quick steps.
        for id in ["t1", "t2", "t3"] {
            let (updated, err) = parse_result(&update_todo(
                &json!({ "__sessionId": "s1", "todoId": id, "status": "completed" }),
                &root,
            ));
            assert!(!err);
            assert_eq!(updated["ok"], true);
        }

        // Now closing succeeds.
        let (ended, err) = parse_result(&update(
            &json!({ "__sessionId": "s1", "status": "done" }),
            &root,
        ));
        assert!(!err);
        assert_eq!(ended["ended"], true);
        assert_eq!(ended["plan"]["status"], "done");

        // Adding a todo reopens a done plan.
        let (added, err) = parse_result(&add_todo(
            &json!({ "__sessionId": "s1", "title": "Follow-up check" }),
            &root,
        ));
        assert!(!err);
        assert_eq!(added["added"], true);
        assert_eq!(added["plan"]["status"], "active");
        assert_eq!(added["plan"]["mustCompleteProgress"], "3/4");

        // Clear hides plan from get and returns cleared:true only once.
        let (cleared, err) = parse_result(&clear(&json!({ "__sessionId": "s1" }), &root));
        assert!(!err);
        assert_eq!(cleared["cleared"], true);
        let (cleared_again, err) = parse_result(&clear(&json!({ "__sessionId": "s1" }), &root));
        assert!(!err);
        assert_eq!(cleared_again["cleared"], false);
        let (after, err) = parse_result(&get(&json!({ "__sessionId": "s1" }), &root));
        assert!(!err);
        assert_eq!(after["plan"], Value::Null);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn clear_returns_false_when_no_plan_exists() {
        let root = temp_workspace("clear-noop");
        let (cleared, err) = parse_result(&clear(&json!({ "__sessionId": "s1" }), &root));
        assert!(!err);
        assert_eq!(cleared, json!({ "ok": true, "plan": null, "cleared": false }));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn create_uses_posix_plan_dir_separator() {
        let root = temp_workspace("posix-plan-dir");
        let (created, err) = parse_result(&create(
            &json!({ "__sessionId": "s1", "objective": "POSIX path", "weight": "quick" }),
            &root,
        ));
        assert!(!err);
        let plan_dir = created["plan"]["planDir"].as_str().unwrap();
        assert!(plan_dir.starts_with(".waw/plans/"), "planDir={plan_dir}");
        assert!(!plan_dir.contains('\\'), "planDir={plan_dir}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn update_todo_validates_status_enum() {
        let root = temp_workspace("invalid-status");
        let (_, err) = parse_result(&create(
            &json!({ "__sessionId": "s1", "objective": "Status check", "weight": "quick" }),
            &root,
        ));
        assert!(!err);
        let (bad, is_err) = parse_result(&update_todo(
            &json!({ "__sessionId": "s1", "todoId": "t1", "status": "bogus" }),
            &root,
        ));
        assert!(is_err);
        assert_eq!(
            bad["error"],
            "invalid todo status: bogus (use pending|in_progress|completed|skipped)"
        );
        let (bad_num, is_err) = parse_result(&update_todo(
            &json!({ "__sessionId": "s1", "todoId": "t1", "status": 123 }),
            &root,
        ));
        assert!(is_err);
        assert_eq!(
            bad_num["error"],
            "invalid todo status: 123 (use pending|in_progress|completed|skipped)"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn write_plan_keys_path_by_caller_session_and_requires_plan_dir() {
        let root = temp_workspace("caller-session-key");
        let mut plan = json!({
            "id": "p1",
            "sessionId": "other-session",
            "kind": "problem",
            "title": "Caller Key",
            "objective": "Caller Key",
            "status": "active",
            "planDir": ".waw/plans/p1",
            "todos": []
        })
        .as_object()
        .unwrap()
        .clone();

        write_plan(&root, Some("caller-s1"), &mut plan).unwrap();
        assert!(root.join(".waw/plans/caller-s1.json").is_file());
        assert!(!root.join(".waw/plans/other-session.json").exists());

        let mut missing_dir = plan.clone();
        missing_dir.remove("planDir");
        assert!(write_plan(&root, Some("caller-s2"), &mut missing_dir).is_err());
        assert!(!root.join(".waw/plans/caller-s2.json").exists());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn mirror_failure_leaves_existing_session_file_untouched() {
        let root = temp_workspace("mirror-before-main");
        let original = json!({
            "id": "p1",
            "sessionId": "s1",
            "kind": "problem",
            "title": "Original",
            "objective": "Original",
            "status": "active",
            "planDir": ".waw/plans/p1",
            "todos": []
        });
        fs::create_dir_all(root.join(".waw/plans")).unwrap();
        let session_file = root.join(".waw/plans/s1.json");
        let original_text = serde_json::to_string_pretty(&original).unwrap();
        fs::write(&session_file, &original_text).unwrap();

        // Put a regular file at .waw/plans/p1 so mirror write fails.
        fs::write(root.join(".waw/plans/p1"), "not a directory").unwrap();

        let mut updated = original.as_object().unwrap().clone();
        updated.insert("title".to_string(), json!("Updated"));
        assert!(write_plan(&root, Some("s1"), &mut updated).is_err());
        assert_eq!(fs::read_to_string(&session_file).unwrap(), original_text);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn get_quarantines_corrupt_plan_under_lock() {
        let root = temp_workspace("get-corrupt");
        let plans_dir = root.join(".waw/plans");
        fs::create_dir_all(&plans_dir).unwrap();
        fs::write(plans_dir.join("s1.json"), "{ not valid json").unwrap();

        let (res, err) = parse_result(&get(&json!({ "__sessionId": "s1" }), &root));
        assert!(!err);
        assert_eq!(res["plan"], Value::Null);

        let names: Vec<String> = fs::read_dir(&plans_dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.iter().any(|n| n.starts_with("s1.json.corrupt-")));
        assert!(!names.iter().any(|n| n == "s1.json"));
        assert!(!names.iter().any(|n| n.ends_with(".lock")));

        let _ = fs::remove_dir_all(&root);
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

    #[test]
    fn fence_plan_dir_rejects_traversal_absolute_drive_unc_and_empty() {
        let root = temp_workspace("fence-lexical");
        for bad in [
            "",
            "   ",
            ".",
            ".waw",
            ".waw/plans",
            ".waw/plans/",
            ".waw/goals",
            ".waw/goals/abc123",
            "src",
            ".waw/plans/a/b",
            ".waw/plans/a.b",
            ".waw/plans/.",
            ".waw/plans/..",
            "./.waw/plans/abc123",
            ".waw/plans/abc\0def",
            "../../outside",
            ".waw/plans/../../outside",
            "..\\..\\outside",
            "/etc/passwd",
            "\\Windows\\System32",
            "C:\\temp\\escape",
            "C:/temp/escape",
            "D:relative",
            "\\\\server\\share\\plan",
        ] {
            assert!(
                fence_plan_dir(&root, bad).is_err(),
                "expected fence_plan_dir to reject {bad:?}"
            );
        }
        let ok = fence_plan_dir(&root, ".waw/plans/abc123").unwrap();
        assert!(ok.ends_with(Path::new(".waw").join("plans").join("abc123")));
        let ok_bs = fence_plan_dir(&root, ".waw\\plans\\abc_123-xyz").unwrap();
        assert!(ok_bs.ends_with(Path::new(".waw").join("plans").join("abc_123-xyz")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn fence_plan_dir_rejects_intermediate_symlinks() {
        let root = temp_workspace("fence-int-symlink-root");
        let outside = temp_workspace("fence-int-symlink-outside");
        fs::create_dir_all(outside.join("plans")).unwrap();

        let waw_link = root.join(".waw");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, &waw_link).unwrap();
        }
        #[cfg(windows)]
        {
            if let Err(err) = std::os::windows::fs::symlink_dir(&outside, &waw_link) {
                if err.raw_os_error() == Some(1314) {
                    let _ = fs::remove_dir_all(&root);
                    let _ = fs::remove_dir_all(&outside);
                    return;
                }
                panic!("failed to create symlink dir for test: {err}");
            }
        }
        assert!(fence_plan_dir(&root, ".waw/plans/abc123").is_err());

        let _ = fs::remove_dir(&waw_link);
        fs::create_dir_all(&waw_link).unwrap();
        let plans_link = waw_link.join("plans");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, &plans_link).unwrap();
        }
        #[cfg(windows)]
        {
            std::os::windows::fs::symlink_dir(&outside, &plans_link).unwrap();
        }
        assert!(fence_plan_dir(&root, ".waw/plans/abc123").is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn fence_plan_dir_rejects_symlink_target() {
        let root = temp_workspace("fence-symlink-root");
        let outside = temp_workspace("fence-symlink-outside");
        fs::create_dir_all(root.join(".waw/plans")).unwrap();
        let link = root.join(".waw/plans/linked");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, &link).unwrap();
        }
        #[cfg(windows)]
        {
            if let Err(err) = std::os::windows::fs::symlink_dir(&outside, &link) {
                if err.raw_os_error() == Some(1314) {
                    let _ = fs::remove_dir_all(&root);
                    let _ = fs::remove_dir_all(&outside);
                    return;
                }
                panic!("failed to create symlink dir for test: {err}");
            }
        }

        assert!(fence_plan_dir(&root, ".waw/plans/linked").is_err());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn write_plan_refuses_tampered_plan_dir_without_writing_outside() {
        let root = temp_workspace("tampered-root");
        let outside = temp_workspace("tampered-outside");
        let escaped_rel = format!(
            "../{}",
            outside.file_name().unwrap().to_string_lossy()
        );
        let mut plan = json!({
            "id": "p1",
            "sessionId": "s1",
            "kind": "problem",
            "title": "Escape",
            "objective": "Escape",
            "status": "active",
            "planDir": escaped_rel,
            "todos": []
        })
        .as_object()
        .unwrap()
        .clone();

        assert!(write_plan(&root, Some("s1"), &mut plan).is_err());
        assert!(!outside.join("meta.json").exists());
        assert!(!outside.join("todos.json").exists());
        assert!(!root.join(".waw/plans/s1.json").exists());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn concurrent_add_todo_preserves_every_todo() {
        let root = temp_workspace("concurrent");
        let (_, err) = parse_result(&create(
            &json!({ "__sessionId": "s1", "objective": "Parallel adds", "weight": "quick" }),
            &root,
        ));
        assert!(!err);

        let workers = 6usize;
        let per_worker = 4usize;
        let mut handles = Vec::new();
        for w in 0..workers {
            let root_clone = root.clone();
            handles.push(std::thread::spawn(move || {
                for i in 0..per_worker {
                    let (_, is_err) = parse_result(&add_todo(
                        &json!({
                            "__sessionId": "s1",
                            "title": format!("worker-{w}-item-{i}")
                        }),
                        &root_clone,
                    ));
                    assert!(!is_err);
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }

        let stored: Value = serde_json::from_str(
            &fs::read_to_string(root.join(".waw/plans/s1.json")).unwrap(),
        )
        .unwrap();
        let todos = stored["todos"].as_array().unwrap();
        // 3 initial quick-template todos + workers * per_worker added todos.
        assert_eq!(todos.len(), 3 + workers * per_worker);
        for w in 0..workers {
            for i in 0..per_worker {
                let expected = format!("worker-{w}-item-{i}");
                assert!(
                    todos.iter().any(|t| t["title"].as_str() == Some(&expected)),
                    "missing todo {expected}"
                );
            }
        }
        assert!(!root.join(".waw/plans/s1.lock").exists());

        let _ = fs::remove_dir_all(&root);
    }
}
