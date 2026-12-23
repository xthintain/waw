//! `cmd::goal::*`: the session's thread goal, stored one file per session under
//! `<workspace>/.waw/goals/<sessionId>.json`.
//!
//! The goal is deliberately separate from the plan: a plan is an ordered list,
//! a goal is one objective with a state machine. Both use the same durability
//! rules (atomic rename, quarantine on corrupt input), but keeping the schemas
//! apart is what lets either module be switched off without the other.
//!
//! This module is the execution layer only. The tool names, descriptions and
//! schemas stay in `tui/src/plugins/goal/tools.ts`; the TS handler remains the
//! reference implementation and the fallback.
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{SecondsFormat, Utc};
use serde_json::{Map, Value};

use super::file_atomic::{scoped_lock, write_json_atomic};
use super::result::{arg_string, js_string, ToolResult};

const PLAN_OBJECTIVE_MAX: usize = 4_000;

fn session_key(id: Option<&str>) -> String {
    match id {
        Some(value)
            if !value.is_empty()
                && value.len() <= 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') =>
        {
            value.to_string()
        }
        _ => "current".to_string(),
    }
}

fn goal_file(root: &Path, id: Option<&str>) -> Result<PathBuf, String> {
    let relative = format!(".waw/goals/{}.json", session_key(id));
    super::fs::resolve_against_root(root, &relative)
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

fn read_goal(root: &Path, id: Option<&str>) -> Option<Map<String, Value>> {
    let file = goal_file(root, id).ok()?;
    let text = fs::read_to_string(&file).ok()?;
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(object)) => Some(object),
        Ok(_) => None,
        Err(_) => {
            // A missing file is normal. An unreadable one is evidence; keep it
            // beside the original instead of silently overwriting it next time.
            let quarantine = format!("{}.corrupt-{}", file.display(), now_millis());
            let _ = fs::rename(&file, quarantine);
            None
        }
    }
}

/// Write through a sibling temp file, then rename it into place.
///
/// `updatedAt` is refreshed here, exactly like the TS `writeGoal`: callers build
/// the object they want to return and this is the one place the clock is read.
fn write_goal(root: &Path, goal: &mut Map<String, Value>, id: Option<&str>) -> Result<(), String> {
    let file = goal_file(root, id)?;
    goal.insert("updatedAt".to_string(), Value::String(now_iso()));
    write_json_atomic(&file, &Value::Object(goal.clone()))
}

fn current_goal(root: &Path, id: Option<&str>) -> Option<Map<String, Value>> {
    let goal = read_goal(root, id)?;
    if goal.get("status").and_then(Value::as_str) == Some("cleared") {
        None
    } else {
        Some(goal)
    }
}

fn goal_json(goal: Option<&Map<String, Value>>, remaining: Option<f64>) -> Value {
    let mut output = Map::new();
    output.insert(
        "goal".to_string(),
        goal.map_or(Value::Null, |value| Value::Object(value.clone())),
    );
    if let Some(value) = remaining {
        // JS `JSON.stringify(70)` is `70`, not `70.0`; keep the wire text equal.
        let number = if value.is_finite() && value.fract() == 0.0 {
            Value::from(value as i64)
        } else {
            Value::from(value)
        };
        output.insert("remainingTokens".to_string(), number);
    }
    Value::Object(output)
}

fn status_of(goal: &Map<String, Value>) -> Option<&str> {
    goal.get("status").and_then(Value::as_str)
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn first_non_null(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .filter(|value| !value.is_null())
        .map(js_string)
}

fn error(text: impl Into<String>) -> ToolResult {
    ToolResult::error(text)
}

fn invalid_status(status: &str) -> ToolResult {
    ToolResult::error(format!(
        "invalid status: {status} (use awaiting_confirm|complete)"
    ))
}

fn invalid_action(action: &str) -> ToolResult {
    ToolResult::error(format!(
        "invalid action: {action} (use pause|resume|activate|clear)"
    ))
}

fn update_awaiting(
    root: &Path,
    session: Option<&str>,
    args: &Value,
    mut current: Option<Map<String, Value>>,
) -> ToolResult {
    let clarified = first_non_null(args, "clarifiedObjective")
        .or_else(|| first_non_null(args, "objective"))
        .unwrap_or_default()
        .trim()
        .to_string();
    if clarified.is_empty() {
        return error("awaiting_confirm requires clarifiedObjective");
    }
    if utf16_len(&clarified) > PLAN_OBJECTIVE_MAX {
        return error(format!(
            "clarifiedObjective must be at most {PLAN_OBJECTIVE_MAX} characters"
        ));
    }
    if let Some(goal) = current.as_mut() {
        let status = status_of(goal).unwrap_or("");
        if status != "clarifying" && status != "active" {
            return error("no clarifying goal to confirm");
        }
        goal.insert(
            "status".to_string(),
            Value::String("awaiting_confirm".to_string()),
        );
        goal.insert(
            "clarifiedObjective".to_string(),
            Value::String(clarified.clone()),
        );
        if let Err(message) = write_goal(root, goal, session) {
            return error(message);
        }
        return ToolResult::json(&goal_json(Some(&*goal), None));
    }

    // Desktop extension: no service creates goals here, so the first update may
    // seed one when an objective was supplied.
    let seeded = arg_string(args, "objective").trim().to_string();
    if seeded.is_empty() {
        return error("no clarifying goal to confirm");
    }
    let now = now_iso();
    let mut goal = Map::new();
    goal.insert("objective".to_string(), Value::String(seeded));
    goal.insert(
        "status".to_string(),
        Value::String("awaiting_confirm".to_string()),
    );
    goal.insert("startedAt".to_string(), Value::String(now.clone()));
    goal.insert("updatedAt".to_string(), Value::String(now));
    goal.insert("tokensUsed".to_string(), Value::from(0));
    goal.insert("timeUsedSeconds".to_string(), Value::from(0));
    goal.insert("iterationCount".to_string(), Value::from(0));
    goal.insert(
        "clarifiedObjective".to_string(),
        Value::String(clarified.clone()),
    );
    if let Err(message) = write_goal(root, &mut goal, Some(&session_key(session))) {
        return error(message);
    }
    // write_goal refreshed updatedAt in place, exactly like the TS `next` object
    // the handler returns after awaiting the write.
    ToolResult::json(&goal_json(Some(&goal), None))
}

fn update_complete(
    root: &Path,
    session: Option<&str>,
    current: Option<Map<String, Value>>,
) -> ToolResult {
    let Some(mut goal) = current else {
        return error("no active goal to complete");
    };
    if status_of(&goal) != Some("active") {
        return error("no active goal to complete");
    }
    goal.insert("status".to_string(), Value::String("complete".to_string()));
    if let Err(message) = write_goal(root, &mut goal, session) {
        return error(message);
    }
    ToolResult::json(&goal_json(Some(&goal), None))
}

pub fn get(args: &Value, root: &Path) -> ToolResult {
    let session = arg_string(args, "__sessionId");
    let lock = scoped_lock("goal", root, &session_key(Some(&session)));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let goal = current_goal(root, Some(&session));
    let remaining = goal.as_ref().and_then(|goal| {
        let budget = goal.get("tokenBudget")?.as_f64()?;
        let used = goal
            .get("tokensUsed")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        Some((budget - used).max(0.0))
    });
    ToolResult::json(&goal_json(goal.as_ref(), remaining))
}

pub fn update(args: &Value, root: &Path) -> ToolResult {
    let status = arg_string(args, "status");
    let session = arg_string(args, "__sessionId");
    let lock = scoped_lock("goal", root, &session_key(Some(&session)));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let current = current_goal(root, Some(&session));
    if status == "awaiting_confirm" {
        return update_awaiting(root, Some(&session), args, current);
    }
    if status != "complete" {
        return invalid_status(&status);
    }
    update_complete(root, Some(&session), current)
}

pub fn control(args: &Value, root: &Path) -> ToolResult {
    let action = arg_string(args, "action");
    let session = arg_string(args, "__sessionId");
    let lock = scoped_lock("goal", root, &session_key(Some(&session)));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let current = current_goal(root, Some(&session));

    if action == "clear" {
        let Some(mut goal) = current else {
            return ToolResult::json(&goal_json(None, None));
        };
        goal.insert("status".to_string(), Value::String("cleared".to_string()));
        if let Err(message) = write_goal(root, &mut goal, Some(&session)) {
            return error(message);
        }
        return ToolResult::json(&goal_json(None, None));
    }

    if action == "pause" {
        let Some(mut goal) = current else {
            return error("no running goal to pause");
        };
        let status = status_of(&goal).unwrap_or("");
        if status == "paused" || status == "complete" {
            return error("no running goal to pause");
        }
        goal.insert("status".to_string(), Value::String("paused".to_string()));
        goal.insert("pauseReason".to_string(), Value::String("user".to_string()));
        if let Err(message) = write_goal(root, &mut goal, Some(&session)) {
            return error(message);
        }
        return ToolResult::json(&goal_json(Some(&goal), None));
    }

    if action != "resume" && action != "activate" {
        return invalid_action(&action);
    }
    let Some(mut goal) = current else {
        return if action == "resume" {
            error("no goal to resume")
        } else {
            error("activate requires an existing goal (clarify first)")
        };
    };
    let status = status_of(&goal).unwrap_or("");
    if status == "complete" || status == "cleared" {
        return error("goal already complete");
    }
    goal.insert("status".to_string(), Value::String("active".to_string()));
    let phase = goal
        .get("pursuitPhase")
        .filter(|value| !value.is_null())
        .cloned()
        .unwrap_or_else(|| Value::String("audit".to_string()));
    goal.insert("pursuitPhase".to_string(), phase);
    goal.remove("pauseReason");
    if let Err(message) = write_goal(root, &mut goal, Some(&session)) {
        return error(message);
    }
    ToolResult::json(&goal_json(Some(&goal), None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;

    fn temp_workspace(tag: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "waw-goal-{tag}-{}-{seq}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn parse_result(result: &ToolResult) -> (Value, bool) {
        let body = serde_json::to_value(result).unwrap();
        let text = body["content"][0]["text"].as_str().unwrap();
        let is_err = body["isError"].as_bool().unwrap_or(false);
        (
            serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_string())),
            is_err,
        )
    }

    #[test]
    fn concurrent_update_and_control_leave_valid_state_and_no_tmp_files() {
        let root = temp_workspace("concurrent");
        let (_, is_err) = parse_result(&update(
            &json!({
                "__sessionId": "s1",
                "status": "awaiting_confirm",
                "objective": "Ship atomic goals",
                "clarifiedObjective": "Ship atomic goals"
            }),
            &root,
        ));
        assert!(!is_err);
        let (_, is_err) = parse_result(&control(
            &json!({ "__sessionId": "s1", "action": "activate" }),
            &root,
        ));
        assert!(!is_err);

        let mut handles = Vec::new();
        for i in 0..8 {
            let root_clone = root.clone();
            handles.push(thread::spawn(move || {
                for _ in 0..5 {
                    let action = if i % 2 == 0 { "pause" } else { "resume" };
                    let _ = control(
                        &json!({ "__sessionId": "s1", "action": action }),
                        &root_clone,
                    );
                    let _ = update(
                        &json!({
                            "__sessionId": "s1",
                            "status": "awaiting_confirm",
                            "clarifiedObjective": format!("refined-{i}")
                        }),
                        &root_clone,
                    );
                }
            }));
        }
        for handle in handles {
            handle.join().unwrap();
        }

        let (state, is_err) = parse_result(&get(&json!({ "__sessionId": "s1" }), &root));
        assert!(!is_err);
        assert!(state["goal"].is_object());
        let status = state["goal"]["status"].as_str().unwrap();
        assert!(matches!(status, "active" | "paused" | "awaiting_confirm"));

        let leftovers: Vec<_> = fs::read_dir(root.join(".waw/goals"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().and_then(|e| e.to_str()) == Some("tmp"))
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_symlinked_goal_file_outside_workspace() {
        let root = temp_workspace("symlink-root");
        let outside = temp_workspace("symlink-outside");
        fs::create_dir_all(root.join(".waw/goals")).unwrap();
        let secret = outside.join("s1.json");
        let original = r#"{"objective":"secret","status":"active"}"#;
        fs::write(&secret, original).unwrap();
        let link = root.join(".waw/goals/s1.json");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, &link).unwrap();
        }
        #[cfg(windows)]
        {
            if let Err(err) = std::os::windows::fs::symlink_file(&secret, &link) {
                if err.raw_os_error() == Some(1314) {
                    let _ = fs::remove_dir_all(&root);
                    let _ = fs::remove_dir_all(&outside);
                    return;
                }
                panic!("failed to create symlink for test: {err}");
            }
        }

        let (read_out, read_err) = parse_result(&get(&json!({ "__sessionId": "s1" }), &root));
        assert!(!read_err);
        assert_eq!(read_out["goal"], Value::Null);

        let (_, write_err) = parse_result(&update(
            &json!({
                "__sessionId": "s1",
                "status": "awaiting_confirm",
                "objective": "tamper",
                "clarifiedObjective": "tamper"
            }),
            &root,
        ));
        assert!(write_err);
        assert_eq!(fs::read_to_string(&secret).unwrap(), original);

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }
}
