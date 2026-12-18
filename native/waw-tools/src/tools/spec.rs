//! `spec::*` — spec-kit workflow tool entry points (17 tools).
//!
//! Mirrors `tui/src/plugins/spec/tools.ts`. Each capability tool attaches its
//! method book (`<skillsDir>/waw-spec-<book>/SKILL.md`, honoring
//! `.edited/SKILL.md`) as the first content block and the JSON payload as the
//! second. Navigation tools (`spec::index`, `spec::read`) return one block.

use std::path::Path;

use serde_json::{json, Value};

use super::result::ToolResult;
use super::skill::read_main_book;
use super::spec_ops::{
    op_analyze, op_create, op_index, op_read, op_toggle_task, op_write, op_write_contract, opt_str,
};

fn skills_dir(args: &Value) -> Option<&Path> {
    opt_str(args, "__skillsDir")
        .filter(|s| !s.is_empty())
        .map(Path::new)
}

fn method_text(args: &Value, book_id: &str) -> String {
    let body = skills_dir(args).and_then(|dir| read_main_book(dir, book_id));
    match body {
        Some(text) => format!("## 方法书：{book_id}\n\n{}", text.trim()),
        None => format!(
            "## 方法书：{book_id}\n\n（未找到 {book_id}/SKILL.md；按当前产物与仓库规则推进，可用 skill::read 检查。）"
        ),
    }
}

fn with_method(args: &Value, book_id: &str, value: &Value, is_error: bool) -> ToolResult {
    let json_text = match serde_json::to_string_pretty(value) {
        Ok(text) => text,
        Err(err) => return ToolResult::error(format!("json encode failed: {err}")),
    };
    ToolResult::texts(vec![method_text(args, book_id), json_text], is_error)
}

fn run_capability(args: &Value, book_id: &str, result: Result<Value, String>) -> ToolResult {
    match result {
        Ok(value) => with_method(args, book_id, &value, false),
        Err(error) => with_method(args, book_id, &json!({ "ok": false, "error": error }), true),
    }
}

pub fn index(args: &Value, workspace: &Path) -> ToolResult {
    match op_index(args, workspace) {
        Ok(value) => ToolResult::json(&value),
        Err(error) => ToolResult::error(format!("spec: {error}")),
    }
}

pub fn read(args: &Value, workspace: &Path) -> ToolResult {
    match op_read(args, workspace) {
        Ok(value) => ToolResult::json(&value),
        Err(error) => ToolResult::error(format!("spec: {error}")),
    }
}

pub fn new_feature(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(args, "waw-spec-specify", op_create(args, workspace))
}

pub fn specify(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-specify",
        op_write(args, workspace, "spec", Some("specify")),
    )
}

pub fn clarify(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-clarify",
        op_write(args, workspace, "spec", Some("clarify")),
    )
}

pub fn plan(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-plan",
        op_write(args, workspace, "plan", Some("plan")),
    )
}

pub fn research(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-research",
        op_write(args, workspace, "research", Some("plan")),
    )
}

pub fn data_model(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-data-model",
        op_write(args, workspace, "data-model", Some("plan")),
    )
}

pub fn contracts(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-contracts",
        op_write_contract(args, workspace),
    )
}

pub fn quickstart(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-quickstart",
        op_write(args, workspace, "quickstart", Some("plan")),
    )
}

pub fn tasks(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-tasks",
        op_write(args, workspace, "tasks", Some("tasks")),
    )
}

pub fn tests(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-tests",
        op_write(args, workspace, "tests", Some("tasks")),
    )
}

pub fn analyze(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(args, "waw-spec-analyze", op_analyze(args, workspace))
}

pub fn checklist(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-checklist",
        op_write(args, workspace, "checklist", None),
    )
}

pub fn implement(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(args, "waw-spec-implement", op_toggle_task(args, workspace))
}

pub fn verify(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-verify",
        op_write(args, workspace, "verify", Some("verify")),
    )
}

pub fn constitution(args: &Value, workspace: &Path) -> ToolResult {
    run_capability(
        args,
        "waw-spec-constitution",
        op_write(args, workspace, "constitution", None),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::plan_core::random_hex;
    use std::fs;
    use std::path::PathBuf;

    fn temp_ws(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "waw-spec-{tag}-{}-{}",
            std::process::id(),
            random_hex(6)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn payload(res: &ToolResult) -> (Value, bool) {
        let body = serde_json::to_value(res).unwrap();
        let blocks = body["content"].as_array().unwrap();
        let last = blocks.last().unwrap()["text"].as_str().unwrap();
        let err = body["isError"].as_bool().unwrap_or(false);
        (serde_json::from_str(last).unwrap(), err)
    }

    #[test]
    fn full_spec_workflow_round_trip() {
        let ws = temp_ws("flow");
        let (created, err) = payload(&new_feature(
            &json!({ "name": "Digest", "description": "每天汇总" }),
            &ws,
        ));
        assert!(!err);
        let id = created["feature"]["id"].as_str().unwrap().to_string();
        assert_eq!(id, "001-digest");

        let (planned, err) = payload(&plan(
            &json!({
                "feature": id,
                "mode": "overwrite",
                "content": "## Summary\n\n先做存储。\n\n## Technical Context\n\nRust。"
            }),
            &ws,
        ));
        assert!(!err);
        assert_eq!(planned["ok"], true);

        let (sec, err) = payload(&read(
            &json!({ "feature": id, "artifact": "plan", "section": "technical-context" }),
            &ws,
        ));
        assert!(!err);
        assert_eq!(
            sec["text"].as_str().unwrap().trim_end(),
            "## Technical Context\n\nRust。"
        );

        let (contract, err) = payload(&contracts(
            &json!({ "feature": id, "file": "http-api.md", "content": "## GET /health\n\nok" }),
            &ws,
        ));
        assert!(!err);
        assert_eq!(contract["file"], "001-digest/contracts/http-api.md");

        let _ = tasks(
            &json!({
                "feature": id,
                "mode": "overwrite",
                "content": "- [ ] T001 cover FR-001\n- [ ] T002 done\n"
            }),
            &ws,
        );
        let (ticked, err) = payload(&implement(&json!({ "feature": id, "taskId": "T001" }), &ws));
        assert!(!err);
        assert_eq!(ticked["total"], 2);
        assert_eq!(ticked["remaining"], 1);

        let (analysis, err) = payload(&analyze(&json!({ "feature": id }), &ws));
        assert!(!err);
        assert_eq!(analysis["tasks"]["open"], 1);

        let _ = fs::remove_dir_all(&ws);
    }
}
