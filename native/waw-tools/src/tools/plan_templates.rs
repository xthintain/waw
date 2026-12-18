//! Starting templates, kind inference, stage/skill mapping and model summary
//! projection for `cmd::plan::*`.
//!
//! Mirrors `packages/plan-core/src/templates.ts` and
//! `tui/src/plugins/plan/tools.ts#summaryForModel`.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::plan_core::{is_closed, js_slice_prefix, must_todos, str_of};

const HINT: &str = "Work only on currentTodo. Mark it completed via cmd::plan::update_todo, then the next item is assigned. Full TODO list is in the Plan UI — do not paste into chat.";

#[derive(Debug, Clone)]
pub struct TemplateRow {
    pub scaffold_step: String,
    pub title: String,
    pub stage: String,
}

impl TemplateRow {
    fn static_row(scaffold_step: &str, title: &str, stage: &str) -> Self {
        Self {
            scaffold_step: scaffold_step.to_string(),
            title: title.to_string(),
            stage: stage.to_string(),
        }
    }
}

pub fn slugify(title: &str) -> String {
    static NON_ALNUM: OnceLock<Regex> = OnceLock::new();
    let re = NON_ALNUM.get_or_init(|| Regex::new(r"[^\p{L}\p{N}]+").unwrap());
    let lowered = title.to_lowercase();
    let replaced = re.replace_all(&lowered, "-");
    let trimmed = replaced.trim_matches('-');
    js_slice_prefix(trimmed, 80)
}

pub fn infer_plan_kind(objective: &str) -> &'static str {
    static PROBLEM_RE: OnceLock<Regex> = OnceLock::new();
    static PROJECT_RE: OnceLock<Regex> = OnceLock::new();
    let problem_re =
        PROBLEM_RE.get_or_init(|| Regex::new(r"bug|fix|报错|故障|排障|reproduce|error").unwrap());
    let project_re = PROJECT_RE
        .get_or_init(|| Regex::new(r"新项目|从零|scaffold|初始化项目|create project|新建").unwrap());
    let lowered = objective.to_lowercase();
    if problem_re.is_match(&lowered) {
        return "problem";
    }
    if project_re.is_match(&lowered) {
        return "project";
    }
    "feature"
}

fn plan_templates(kind: &str) -> Vec<TemplateRow> {
    match kind {
        "project" => vec![
            TemplateRow::static_row("gather-requirements", "采集主题与必须询问项", "locate"),
            TemplateRow::static_row("freeze-decisions", "固化技术决策（门槛 Q71–Q74）", "locate"),
            TemplateRow::static_row("write-principles", "写 docs/project-principles.md", "implement"),
            TemplateRow::static_row("scaffold-dirs", "初始化目录与工程配置", "implement"),
            TemplateRow::static_row("logging-baseline", "日志 / request id 骨架就位", "implement"),
            TemplateRow::static_row("verify", "跑通最小闭环并记录验证", "verify"),
        ],
        "problem" => vec![
            TemplateRow::static_row("reproduce", "稳定复现与现象记录", "locate"),
            TemplateRow::static_row("hypothesize", "假设与排除顺序", "locate"),
            TemplateRow::static_row("evidence", "收集证据（日志/代码路径）", "locate"),
            TemplateRow::static_row("fix", "最小修复", "implement"),
            TemplateRow::static_row("regression", "回归验证", "verify"),
            TemplateRow::static_row("postmortem", "简要复盘", "verify"),
        ],
        _ => vec![
            TemplateRow::static_row("clarify-scope", "明确目标、非目标、验收标准", "locate"),
            TemplateRow::static_row("blast-radius", "影响面（谁依赖、改哪些层）", "locate"),
            TemplateRow::static_row("write-plan", "分步实现计划（每步可验证）", "locate"),
            TemplateRow::static_row("implement", "按计划实现", "implement"),
            TemplateRow::static_row("test-verify", "测试与手动验收", "verify"),
            TemplateRow::static_row("docs-sync", "同步规范/README（若决策变更）", "verify"),
        ],
    }
}

fn quick_template() -> Vec<TemplateRow> {
    vec![
        TemplateRow::static_row("frame", "定形：范围、落点与验收证据", "locate"),
        TemplateRow::static_row("change", "实施最小改动，改完立刻验证", "implement"),
        TemplateRow::static_row("verify", "用真实入口复核并留下证据", "verify"),
    ]
}

pub fn template_for(
    kind: &str,
    weight: &str,
    feature_steps: Option<&[TemplateRow]>,
) -> Vec<TemplateRow> {
    if weight == "quick" {
        return quick_template();
    }
    let mut rows = match (kind, feature_steps) {
        ("feature", Some(steps)) if !steps.is_empty() => steps.to_vec(),
        _ => plan_templates(kind),
    };
    if weight != "deep" {
        return rows;
    }
    let add = |rows: &mut Vec<TemplateRow>, row: TemplateRow, stage: &str, after: bool| {
        if rows.iter().any(|r| r.scaffold_step == row.scaffold_step) {
            return;
        }
        let Some(index) = rows.iter().rposition(|r| r.stage == stage) else {
            return;
        };
        let insert_at = if after { index + 1 } else { index };
        rows.insert(insert_at, row);
    };
    add(
        &mut rows,
        TemplateRow::static_row("blast-radius", "影响面：调用方、协议、数据与发布路径", "locate"),
        "locate",
        true,
    );
    add(
        &mut rows,
        TemplateRow::static_row(
            "observability",
            "观测：上线后看哪些日志/指标，怎样算成功",
            "implement",
        ),
        "implement",
        true,
    );
    add(
        &mut rows,
        TemplateRow::static_row("rollback", "回滚/降级：触发条件、步骤与验证", "verify"),
        "verify",
        false,
    );
    rows
}

pub fn build_template_todos(
    kind: &str,
    weight: &str,
    feature_steps: Option<&[TemplateRow]>,
) -> Vec<Value> {
    template_for(kind, weight, feature_steps)
        .into_iter()
        .enumerate()
        .map(|(index, row)| {
            let order = (index + 1) as i64;
            let mut todo = Map::new();
            todo.insert("id".to_string(), json!(format!("t{order}")));
            todo.insert("order".to_string(), json!(order));
            todo.insert("title".to_string(), json!(row.title));
            todo.insert("mustComplete".to_string(), json!(true));
            todo.insert(
                "status".to_string(),
                json!(if index == 0 { "in_progress" } else { "pending" }),
            );
            todo.insert("scaffoldStep".to_string(), json!(row.scaffold_step));
            todo.insert(
                "detailAnchor".to_string(),
                json!(slugify(&format!("{order}-{}", row.title))),
            );
            todo.insert("stage".to_string(), json!(row.stage));
            Value::Object(todo)
        })
        .collect()
}

/// `STAGE_BY_SCAFFOLD` from shared-types. A plan written by another surface may
/// carry no `stage`; the scaffold is then the only correct source.
pub fn stage_by_scaffold(step: &str) -> &'static str {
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

pub fn stage_skill(stage: &str, scaffold: &str) -> &'static str {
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

pub fn summary_plan_value(plan: &Value) -> Value {
    let empty = Vec::new();
    let todos = plan
        .get("todos")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    let must = must_todos(todos);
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
    Value::Object(plan_out)
}

pub fn summary(plan: Option<&Value>) -> Value {
    match plan {
        Some(value) => json!({ "plan": summary_plan_value(value) }),
        None => json!({ "plan": null }),
    }
}
