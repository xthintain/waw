//! Session plan files (`.waw/plans/<session>.json`), shared with the TUI.
//!
//! The canonical file and the legacy `sessions/<id>.json` pointer + `<planId>/`
//! layout are both readable, matching `SessionPlanService.loadPlan`. Mutations
//! mirror `packages/plan-core` (`updateTodo`/`deleteTodo`/`setPlanStatus`) and
//! write the same canonical + mirror + pointer files Node writes.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};
use waw_contracts::session::{
    PlanStage, PlanTodoItem, PlanTodoKind, PlanTodoStatus, SessionPlan, SessionPlanStatus,
};
use waw_db::repos::workspace::WorkspaceSettingsRepository;

const STAGE_SKILLS: &[(&str, &str)] = &[
    ("waw-stage-locate", "locate"),
    ("waw-stage-implement", "implement"),
    ("waw-stage-verify", "verify"),
];

fn session_key(id: &str) -> &str {
    let valid = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
    if valid {
        id
    } else {
        "current"
    }
}

/// Workspace root used for plan files (`workspaceSettings.workspaceRoot`).
pub async fn workspace_root(settings: &WorkspaceSettingsRepository) -> PathBuf {
    if let Ok(Some(row)) = settings.get_global().await {
        if !row.workspace_root.trim().is_empty() {
            return PathBuf::from(row.workspace_root);
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn read_json(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// Read the canonical file, falling back to the legacy pointer layout.
pub fn read_plan(root: &Path, session_id: &str) -> Option<SessionPlan> {
    let canonical = root
        .join(".waw")
        .join("plans")
        .join(format!("{}.json", session_key(session_id)));
    if let Some(plan) = read_json(&canonical).and_then(|value| {
        serde_json::from_value::<SessionPlan>(value)
            .ok()
            .filter(|plan| !plan.id.is_empty())
    }) {
        return if plan.status == SessionPlanStatus::Cleared {
            None
        } else {
            Some(plan)
        };
    }
    read_legacy_pointer(root, session_id)
}

fn read_legacy_pointer(root: &Path, session_id: &str) -> Option<SessionPlan> {
    let pointer = root
        .join(".waw")
        .join("plans")
        .join("sessions")
        .join(format!("{session_id}.json"));
    let pointer = read_json(&pointer)?;
    let plan_id = pointer.get("activePlanId")?.as_str()?;
    if plan_id.is_empty()
        || !plan_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    {
        return None;
    }
    let dir = root.join(".waw").join("plans").join(plan_id);
    let meta = read_json(&dir.join("meta.json"))?;
    let todos = read_json(&dir.join("todos.json"))?;
    let mut object = meta.as_object()?.clone();
    object.insert("todos".to_owned(), todos);
    object.insert(
        "planDir".to_owned(),
        Value::String(format!(".waw/plans/{plan_id}")),
    );
    serde_json::from_value(Value::Object(object))
        .ok()
        .filter(|plan: &SessionPlan| plan.status != SessionPlanStatus::Cleared)
}

fn must_todos(todos: &[PlanTodoItem]) -> Vec<&PlanTodoItem> {
    let mut out: Vec<&PlanTodoItem> = todos
        .iter()
        .filter(|todo| {
            todo.must_complete
                && !todos
                    .iter()
                    .any(|other| other.parent_id.as_deref() == Some(todo.id.as_str()))
        })
        .collect();
    out.sort_by_key(|todo| todo.order);
    out
}

/// Must-complete leaves that are still open, for the explicit `done` guard.
pub fn open_must_todos(plan: &SessionPlan) -> Vec<&PlanTodoItem> {
    must_todos(&plan.todos)
        .into_iter()
        .filter(|todo| {
            !matches!(
                todo.status,
                PlanTodoStatus::Completed | PlanTodoStatus::Skipped
            )
        })
        .collect()
}

fn is_leaf(todos: &[PlanTodoItem], todo: &PlanTodoItem) -> bool {
    !todos
        .iter()
        .any(|other| other.parent_id.as_deref() == Some(todo.id.as_str()))
}

fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in title.to_lowercase().chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            dash = false;
        } else if !out.is_empty() && !dash {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out.chars().take(80).collect()
}

fn todo_depth(todos: &[PlanTodoItem], todo: &PlanTodoItem) -> usize {
    let mut seen = HashSet::new();
    seen.insert(todo.id.as_str());
    let mut depth = 0;
    let mut parent_id = todo.parent_id.as_deref();
    while let Some(id) = parent_id {
        if !seen.insert(id) {
            break;
        }
        let Some(parent) = todos.iter().find(|row| row.id == id) else {
            break;
        };
        depth += 1;
        parent_id = parent.parent_id.as_deref();
    }
    depth
}

fn rollup_groups(todos: &[PlanTodoItem]) -> Vec<PlanTodoItem> {
    let mut status_by_id: HashMap<String, PlanTodoStatus> = todos
        .iter()
        .map(|todo| (todo.id.clone(), todo.status))
        .collect();
    let mut deepest_first: Vec<&PlanTodoItem> = todos.iter().collect();
    deepest_first.sort_by_key(|todo| std::cmp::Reverse(todo_depth(todos, todo)));
    for todo in deepest_first {
        let is_group = todo.kind == Some(PlanTodoKind::Group);
        let children: Vec<&PlanTodoItem> = todos
            .iter()
            .filter(|row| row.parent_id.as_deref() == Some(todo.id.as_str()))
            .collect();
        if !is_group && children.is_empty() {
            continue;
        }
        let next = if children.is_empty() {
            PlanTodoStatus::Pending
        } else {
            let all_closed = children.iter().all(|child| {
                matches!(
                    status_by_id.get(&child.id).copied().unwrap_or(child.status),
                    PlanTodoStatus::Completed | PlanTodoStatus::Skipped
                )
            });
            if all_closed {
                PlanTodoStatus::Completed
            } else {
                PlanTodoStatus::Pending
            }
        };
        status_by_id.insert(todo.id.clone(), next);
    }
    todos
        .iter()
        .map(|todo| {
            let status = status_by_id.get(&todo.id).copied().unwrap_or(todo.status);
            if status == todo.status {
                todo.clone()
            } else {
                PlanTodoItem {
                    status,
                    ..todo.clone()
                }
            }
        })
        .collect()
}

/// Exactly one leaf task may be `in_progress`; a non-leaf in-progress is cleared.
fn ensure_current(todos: &mut [PlanTodoItem]) {
    let leaves: HashSet<String> = todos
        .iter()
        .filter(|todo| is_leaf(todos, todo))
        .map(|todo| todo.id.clone())
        .collect();
    for todo in todos.iter_mut() {
        if !leaves.contains(&todo.id) && todo.status == PlanTodoStatus::InProgress {
            todo.status = PlanTodoStatus::Pending;
        }
    }
    if todos
        .iter()
        .any(|todo| leaves.contains(&todo.id) && todo.status == PlanTodoStatus::InProgress)
    {
        return;
    }
    let candidate = todos
        .iter()
        .filter(|todo| {
            leaves.contains(&todo.id)
                && todo.must_complete
                && todo.status == PlanTodoStatus::Pending
        })
        .min_by_key(|todo| todo.order)
        .map(|todo| todo.id.clone());
    if let Some(id) = candidate {
        if let Some(todo) = todos.iter_mut().find(|todo| todo.id == id) {
            todo.status = PlanTodoStatus::InProgress;
        }
    }
}

/// Mirrors `normalizePlan`: group status is derived, then one current leaf is ensured.
pub fn normalize(mut plan: SessionPlan) -> SessionPlan {
    plan.todos = rollup_groups(&plan.todos);
    ensure_current(&mut plan.todos);
    plan
}

/// Mirrors `updateTodo` in plan-core.
pub fn update_todo(
    plan: &SessionPlan,
    todo_id: &str,
    title: Option<&str>,
    status: Option<PlanTodoStatus>,
    stage: Option<PlanStage>,
) -> Result<SessionPlan, String> {
    if plan.status == SessionPlanStatus::Cleared {
        return Err("plan is cleared".into());
    }
    let target = plan
        .todos
        .iter()
        .find(|todo| todo.id == todo_id)
        .ok_or_else(|| "plan todo not found".to_owned())?;
    if title.is_none() && status.is_none() && stage.is_none() {
        return Err("provide title, status and/or stage".into());
    }
    if status == Some(PlanTodoStatus::InProgress) && !is_leaf(&plan.todos, target) {
        return Err("a plan group cannot be current; work on its children".into());
    }
    if matches!(
        status,
        Some(PlanTodoStatus::Completed | PlanTodoStatus::Skipped)
    ) && !is_leaf(&plan.todos, target)
    {
        return Err("close the child todos first".into());
    }
    let title = title.map(str::trim);
    if title == Some("") {
        return Err("title required".into());
    }
    let mut todos: Vec<PlanTodoItem> = plan
        .todos
        .iter()
        .map(|todo| {
            if todo.id != target.id {
                if status == Some(PlanTodoStatus::InProgress)
                    && todo.status == PlanTodoStatus::InProgress
                {
                    return PlanTodoItem {
                        status: PlanTodoStatus::Pending,
                        ..todo.clone()
                    };
                }
                return todo.clone();
            }
            let mut next = todo.clone();
            if let Some(title) = title {
                next.title = title.to_owned();
                next.detail_anchor = slugify(&format!("{}-{}", next.order, title));
            }
            if let Some(status) = status {
                next.status = status;
            }
            if let Some(stage) = stage {
                next.stage = Some(stage);
            }
            next
        })
        .collect();
    // updateTodo calls ensureCurrent before normalizePlan; normalize repeats both.
    ensure_current(&mut todos);
    Ok(normalize(SessionPlan {
        todos,
        ..plan.clone()
    }))
}

fn renumber(todos: &[PlanTodoItem]) -> Vec<PlanTodoItem> {
    let mut sorted = todos.to_vec();
    sorted.sort_by_key(|todo| todo.order);
    let order_by_id: HashMap<String, u64> = sorted
        .iter()
        .enumerate()
        .map(|(index, todo)| (todo.id.clone(), index as u64 + 1))
        .collect();
    todos
        .iter()
        .map(|todo| {
            let order = order_by_id.get(&todo.id).copied().unwrap_or(todo.order);
            PlanTodoItem {
                order,
                detail_anchor: slugify(&format!("{order}-{}", todo.title)),
                ..todo.clone()
            }
        })
        .collect()
}

/// Mirrors `deleteTodo`: deleting a group removes every descendant.
pub fn delete_todo(plan: &SessionPlan, todo_id: &str) -> Result<SessionPlan, String> {
    if plan.status == SessionPlanStatus::Cleared {
        return Err("plan is cleared".into());
    }
    if !plan.todos.iter().any(|todo| todo.id == todo_id) {
        return Err("plan todo not found".into());
    }
    let mut removed = HashSet::new();
    removed.insert(todo_id.to_owned());
    loop {
        let mut added = false;
        for todo in &plan.todos {
            if let Some(parent) = &todo.parent_id {
                if removed.contains(parent) && !removed.contains(&todo.id) {
                    removed.insert(todo.id.clone());
                    added = true;
                }
            }
        }
        if !added {
            break;
        }
    }
    let todos: Vec<PlanTodoItem> = plan
        .todos
        .iter()
        .filter(|todo| !removed.contains(&todo.id))
        .cloned()
        .collect();
    Ok(normalize(SessionPlan {
        todos: renumber(&todos),
        ..plan.clone()
    }))
}

pub fn set_status(plan: &SessionPlan, status: SessionPlanStatus) -> SessionPlan {
    normalize(SessionPlan {
        status,
        ..plan.clone()
    })
}

fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn atomic_write(path: &Path, value: &Value) {
    let Some(parent) = path.parent() else {
        return;
    };
    if std::fs::create_dir_all(parent).is_err() {
        return;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let text = format!(
        "{}\n",
        serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".into())
    );
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(tmp, path);
    }
}

fn plan_dir_path(root: &Path, plan: &SessionPlan) -> PathBuf {
    let candidate = Path::new(&plan.plan_dir);
    if plan.plan_dir.starts_with(".waw/plans/") && !candidate.is_absolute() {
        root.join(candidate)
    } else {
        root.join(".waw").join("plans").join(&plan.id)
    }
}

fn write_plan_dir(root: &Path, plan: &SessionPlan) {
    let dir = plan_dir_path(root, plan);
    let mut meta = serde_json::to_value(plan).unwrap_or(Value::Null);
    if let Some(object) = meta.as_object_mut() {
        object.remove("todos");
        object.remove("planDir");
    }
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    atomic_write(&dir.join("meta.json"), &meta);
    atomic_write(
        &dir.join("todos.json"),
        &serde_json::to_value(&plan.todos).unwrap_or(Value::Null),
    );
}

fn write_pointer(root: &Path, session_id: &str, plan_id: Option<&str>) {
    let path = root
        .join(".waw")
        .join("plans")
        .join("sessions")
        .join(format!("{session_id}.json"));
    atomic_write(
        &path,
        &json!({ "activePlanId": plan_id, "updatedAt": now_iso() }),
    );
}

pub fn persist(root: &Path, session_id: &str, plan: &SessionPlan) -> SessionPlan {
    let next = SessionPlan {
        updated_at: now_iso(),
        ..plan.clone()
    };
    let canonical = root
        .join(".waw")
        .join("plans")
        .join(format!("{}.json", session_key(session_id)));
    atomic_write(
        &canonical,
        &serde_json::to_value(&next).unwrap_or(Value::Null),
    );
    write_plan_dir(root, &next);
    next
}

/// Clears the plan the way Node does: keep a `cleared` tombstone and drop the pointer.
pub fn clear_plan(root: &Path, session_id: &str, plan: &SessionPlan) {
    let cleared = SessionPlan {
        status: SessionPlanStatus::Cleared,
        updated_at: now_iso(),
        ..plan.clone()
    };
    let canonical = root
        .join(".waw")
        .join("plans")
        .join(format!("{}.json", session_key(session_id)));
    atomic_write(
        &canonical,
        &serde_json::to_value(&cleared).unwrap_or(Value::Null),
    );
    write_plan_dir(root, &cleared);
    write_pointer(root, session_id, None);
}

fn current_todo(todos: &[PlanTodoItem]) -> Option<&PlanTodoItem> {
    must_todos(todos)
        .into_iter()
        .find(|todo| todo.status == PlanTodoStatus::InProgress)
}

fn stage_of(todo: &PlanTodoItem) -> PlanStage {
    if let Some(stage) = todo.stage {
        return stage;
    }
    match todo.scaffold_step.as_str() {
        "write-principles" | "scaffold-dirs" | "logging-baseline" | "change" | "implement"
        | "observability" | "spec-implement" | "fix" => PlanStage::Implement,
        "verify" | "test-verify" | "docs-sync" | "rollback" | "spec-verify" | "regression"
        | "postmortem" => PlanStage::Verify,
        _ => PlanStage::Locate,
    }
}

fn stage_skill(stage: PlanStage) -> &'static str {
    match stage {
        PlanStage::Locate => "waw-stage-locate",
        PlanStage::Implement => "waw-stage-implement",
        PlanStage::Verify => "waw-stage-verify",
    }
}

/// `SessionPlanService.summaryForModel`, field for field.
pub fn summary(plan: Option<&SessionPlan>) -> Value {
    let Some(plan) = plan else {
        return json!({ "plan": null });
    };
    let must = must_todos(&plan.todos);
    let done = must
        .iter()
        .filter(|todo| {
            matches!(
                todo.status,
                PlanTodoStatus::Completed | PlanTodoStatus::Skipped
            )
        })
        .count();
    let current = current_todo(&plan.todos).map(|todo| {
        let stage = stage_of(todo);
        json!({
            "id": todo.id,
            "order": todo.order,
            "title": todo.title,
            "status": todo.status,
            "scaffoldStep": todo.scaffold_step,
            "detailAnchor": todo.detail_anchor,
            "stage": stage,
            "skill": stage_skill(stage),
        })
    });
    json!({
        "plan": {
            "id": plan.id,
            "kind": plan.kind,
            "weight": plan.weight.unwrap_or(waw_contracts::session::PlanWeight::Standard),
            "title": plan.title,
            "status": plan.status,
            "mustCompleteProgress": format!("{done}/{}", must.len()),
            "currentTodo": current,
            "planDir": plan.plan_dir,
            "hint": "Work only on currentTodo. Mark it completed via cmd::plan::update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.",
        }
    })
}

/// Diagnostic only: the stage skill ids that must stay in sync with Node.
pub fn stage_skills() -> &'static [(&'static str, &'static str)] {
    STAGE_SKILLS
}

/// Quarantine an unparsable plan file instead of silently overwriting it.
pub fn quarantine(root: &Path, session_id: &str) {
    let path = root
        .join(".waw")
        .join("plans")
        .join(format!("{}.json", session_key(session_id)));
    if !path.exists() {
        return;
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let target = path.with_extension(format!("json.corrupt-{stamp}"));
    let _ = std::fs::rename(path, target);
}

#[cfg(test)]
mod tests {
    use super::*;
    use waw_contracts::session::{PlanTodoKind, SessionPlanKind, SessionPlanStatus};

    fn todo(id: &str, order: u64, status: PlanTodoStatus) -> PlanTodoItem {
        PlanTodoItem {
            id: id.into(),
            order,
            title: id.into(),
            must_complete: true,
            status,
            scaffold_step: "implement".into(),
            detail_anchor: id.into(),
            stage: None,
            parent_id: None,
            kind: Some(PlanTodoKind::Task),
        }
    }

    fn plan(todos: Vec<PlanTodoItem>) -> SessionPlan {
        SessionPlan {
            id: "p1".into(),
            session_id: "s1".into(),
            kind: SessionPlanKind::Feature,
            weight: None,
            title: "Plan".into(),
            objective: "obj".into(),
            status: SessionPlanStatus::Active,
            todos,
            plan_dir: ".waw/plans/p1".into(),
            created_at: "t0".into(),
            updated_at: "t0".into(),
        }
    }

    #[test]
    fn summary_reports_only_the_current_item_and_progress() {
        let value = summary(Some(&plan(vec![
            todo("a", 1, PlanTodoStatus::Completed),
            todo("b", 2, PlanTodoStatus::InProgress),
            todo("c", 3, PlanTodoStatus::Pending),
        ])));
        assert_eq!(value["plan"]["mustCompleteProgress"], "1/3");
        assert_eq!(value["plan"]["currentTodo"]["id"], "b");
        assert_eq!(value["plan"]["currentTodo"]["stage"], "implement");
        assert_eq!(value["plan"]["currentTodo"]["skill"], "waw-stage-implement");
        assert_eq!(value["plan"]["weight"], "standard");
        assert_eq!(summary(None), json!({ "plan": null }));
    }

    #[test]
    fn groups_and_children_are_not_must_todos() {
        let mut group = todo("g", 0, PlanTodoStatus::Pending);
        group.kind = Some(PlanTodoKind::Group);
        let mut child = todo("c", 1, PlanTodoStatus::InProgress);
        child.parent_id = Some("g".into());
        let value = summary(Some(&plan(vec![group, child])));
        assert_eq!(value["plan"]["mustCompleteProgress"], "0/1");
        assert_eq!(value["plan"]["currentTodo"]["id"], "c");
    }

    #[test]
    fn session_key_rejects_path_characters() {
        assert_eq!(session_key("s1"), "s1");
        assert_eq!(session_key("../x"), "current");
        assert_eq!(session_key(""), "current");
    }

    #[test]
    fn completing_the_current_todo_assigns_the_next_one() {
        let plan = plan(vec![
            todo("a", 1, PlanTodoStatus::Completed),
            todo("b", 2, PlanTodoStatus::InProgress),
            todo("c", 3, PlanTodoStatus::Pending),
        ]);
        let next = update_todo(
            &plan,
            "b",
            Some("  Renamed  "),
            Some(PlanTodoStatus::Completed),
            Some(PlanStage::Verify),
        )
        .expect("update");
        assert_eq!(next.todos[1].title, "Renamed");
        assert_eq!(next.todos[1].status, PlanTodoStatus::Completed);
        assert_eq!(next.todos[1].stage, Some(PlanStage::Verify));
        assert_eq!(next.todos[1].detail_anchor, "2-renamed");
        assert_eq!(next.todos[2].status, PlanTodoStatus::InProgress);
    }

    #[test]
    fn deleting_a_group_removes_descendants_and_renumbers() {
        let mut group = todo("g", 1, PlanTodoStatus::Pending);
        group.kind = Some(PlanTodoKind::Group);
        let mut child = todo("c", 2, PlanTodoStatus::Pending);
        child.parent_id = Some("g".into());
        let plan = plan(vec![group, child, todo("d", 3, PlanTodoStatus::Pending)]);
        let next = delete_todo(&plan, "g").expect("delete");
        assert_eq!(next.todos.len(), 1);
        assert_eq!(next.todos[0].id, "d");
        assert_eq!(next.todos[0].order, 1);
        assert_eq!(next.todos[0].status, PlanTodoStatus::InProgress);
    }

    #[test]
    fn group_status_rolls_up_from_children() {
        let mut group = todo("g", 1, PlanTodoStatus::Pending);
        group.kind = Some(PlanTodoKind::Group);
        let mut child = todo("c", 2, PlanTodoStatus::InProgress);
        child.parent_id = Some("g".into());
        let plan = plan(vec![group, child]);
        assert_eq!(
            open_must_todos(&plan)
                .iter()
                .map(|t| &t.id)
                .collect::<Vec<_>>(),
            vec!["c"]
        );
        let next = set_status(&plan, SessionPlanStatus::Done);
        assert_eq!(next.status, SessionPlanStatus::Done);
        assert_eq!(next.todos[0].status, PlanTodoStatus::Pending);
    }
}
