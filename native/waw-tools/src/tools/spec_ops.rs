//! Core spec-kit operations (`index`, `read`, `write`, `create`, `write_contract`,
//! `toggle_task`, `analyze`). Mirrors `tui/src/plugins/spec/service.ts`.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::Utc;
use regex::Regex;
use serde_json::{json, Map, Value};

use super::result::arg_string;
use super::spec_sections::{
    estimate_tokens, find_section, js_slice_range, section_text, split_sections, starts_with_h2,
    utf16_len,
};
use super::spec_store::{
    advance_stage, feature_slug, is_spec_stage, is_valid_artifact_id, is_valid_contract_file,
    is_valid_feature_id, list_feature_ids, load_template, mtime_ms, next_feature_id,
    now_millis_i64, readdir_names, scan_feature, scan_feature_entry, scan_workspace,
    seed_constitution, seed_templates, spec_paths, write_feature_index, FeatureEntry, SpecPaths,
    CONSTITUTION_PATH, SPEC_STAGES,
};

const READ_DEFAULT_CHARS: usize = 32_000;
const READ_MAX_CHARS: usize = 64_000;

pub fn opt_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn templates_dir(args: &Value) -> Option<&Path> {
    opt_str(args, "__templatesDir")
        .filter(|s| !s.is_empty())
        .map(Path::new)
}

fn read_cap(value: Option<&Value>) -> usize {
    let Some(n) = value.and_then(Value::as_f64) else {
        return READ_DEFAULT_CHARS;
    };
    let trunc = n.trunc();
    if !trunc.is_finite() || trunc <= 0.0 {
        return READ_DEFAULT_CHARS;
    }
    (trunc as usize).min(READ_MAX_CHARS)
}

fn require_feature(raw: Option<&str>) -> Result<String, String> {
    let id = raw.unwrap_or("").trim().to_string();
    if id.is_empty() {
        return Err("feature required（先用 spec::index 看已有 feature id）".to_string());
    }
    if !is_valid_feature_id(&id) {
        return Err(format!("非法的 feature id：{id}（形如 001-my-feature）"));
    }
    Ok(id)
}

fn require_artifact(raw: Option<&str>) -> Result<String, String> {
    let trimmed = raw.unwrap_or("spec").trim();
    let id = if trimmed.is_empty() { "spec" } else { trimmed };
    if !is_valid_artifact_id(id) {
        return Err(format!("非法的 artifact id：{id}"));
    }
    Ok(id.to_string())
}

fn feature_dir(paths: &SpecPaths, raw: Option<&str>) -> Result<(String, PathBuf), String> {
    let id = require_feature(raw)?;
    let dir = paths.specs_dir.join(&id);
    if !dir.exists() {
        let known = list_feature_ids(&paths.specs_dir).unwrap_or_default();
        let suffix = if known.is_empty() {
            String::new()
        } else {
            format!("（已有：{}）", known.join(", "))
        };
        return Err(format!("feature 不存在：{id}{suffix}"));
    }
    Ok((id, dir))
}

fn fill_spec_template(template: &str, id: &str, name: &str, description: &str) -> String {
    let date = Utc::now().format("%Y-%m-%d").to_string();
    template
        .replace("[FEATURE NAME]", name)
        .replace("[###-feature-name]", id)
        .replace("[DATE]", &date)
        .replace("<用户描述>", description)
}

fn read_file_at(
    file: &Path,
    artifact: &str,
    args: &Value,
    feature: Option<&str>,
) -> Result<Value, String> {
    let text = fs::read_to_string(file).map_err(|e| format!("read {}: {e}", file.display()))?;
    let sections = split_sections(&text);
    let wanted = opt_str(args, "section").map(str::trim).unwrap_or("");
    let matched = if wanted.is_empty() {
        None
    } else {
        match find_section(&sections, wanted) {
            Some(sec) => Some(sec),
            None => {
                let anchors: Vec<&str> = sections.iter().map(|s| s.anchor.as_str()).collect();
                return Err(format!(
                    "没有这个 section：{wanted}（可用：{}）",
                    anchors.join(", ")
                ));
            }
        }
    };
    let whole = match matched {
        Some(sec) => section_text(&text, sec),
        None => text,
    };
    let whole_chars = utf16_len(&whole);
    let offset = args
        .get("offset")
        .and_then(Value::as_f64)
        .map(f64::trunc)
        .filter(|n| n.is_finite() && *n > 0.0)
        .map(|n| n as usize)
        .unwrap_or(0);
    let cap = read_cap(args.get("maxChars"));
    let slice = js_slice_range(&whole, offset, cap);
    let truncated = offset.saturating_add(cap) < whole_chars;

    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    if let Some(f) = feature {
        out.insert("feature".to_string(), json!(f));
    }
    out.insert("artifact".to_string(), json!(artifact));
    if let Some(sec) = matched {
        out.insert("section".to_string(), json!(sec.anchor));
    }
    out.insert("text".to_string(), json!(slice));
    out.insert("chars".to_string(), json!(whole_chars));
    out.insert("truncated".to_string(), json!(truncated));
    out.insert(
        "nextOffset".to_string(),
        if truncated {
            json!(offset + cap)
        } else {
            Value::Null
        },
    );
    out.insert("sections".to_string(), json!(sections));
    Ok(Value::Object(out))
}

pub fn op_index(args: &Value, workspace: &Path) -> Result<Value, String> {
    let paths = spec_paths(workspace);
    let feature = opt_str(args, "feature").filter(|s| !s.is_empty());
    if let Some(f) = feature {
        let (id, _) = feature_dir(&paths, Some(f))?;
        let Some(entry) = scan_feature_entry(&paths.specs_dir, &id)? else {
            return Err(format!("feature 索引失败：{id}"));
        };
        return Ok(json!({ "ok": true, "index": entry }));
    }
    let idx = scan_workspace(workspace)?;
    Ok(json!({ "ok": true, "index": idx }))
}

pub fn op_read(args: &Value, workspace: &Path) -> Result<Value, String> {
    let paths = spec_paths(workspace);
    let artifact = require_artifact(opt_str(args, "artifact"))?;
    let tdir = templates_dir(args);

    if artifact == "constitution" {
        seed_constitution(&paths, tdir)?;
        return read_file_at(&paths.constitution, "constitution", args, None);
    }

    if artifact == "contracts" {
        let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
        let contracts_dir = dir.join("contracts");
        if !contracts_dir.exists() {
            return Err("contracts 目录不存在（先用 spec::contracts 写一个契约）".to_string());
        }
        let file = opt_str(args, "file").map(str::trim).unwrap_or("");
        if file.is_empty() {
            let mut files = readdir_names(&contracts_dir)?;
            files.sort();
            let text = if files.is_empty() {
                "(空目录)".to_string()
            } else {
                files
                    .iter()
                    .map(|name| format!("- {name}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            let chars = utf16_len(&text);
            return Ok(json!({
                "ok": true,
                "feature": id,
                "artifact": "contracts",
                "text": text,
                "chars": chars,
                "truncated": false,
                "nextOffset": null,
                "sections": [],
            }));
        }
        if !is_valid_contract_file(file) {
            return Err(format!("非法的契约文件：{file}（形如 <name>.md）"));
        }
        let target = contracts_dir.join(file);
        if !target.exists() {
            let mut files = readdir_names(&contracts_dir)?;
            files.sort();
            let existing = if files.is_empty() {
                "无".to_string()
            } else {
                files.join(", ")
            };
            return Err(format!("契约不存在：{file}（该 feature 已有：{existing}）"));
        }
        return read_file_at(&target, "contracts", args, Some(&id));
    }

    let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
    let file = dir.join(format!("{artifact}.md"));
    if !file.exists() {
        let dir_files: Vec<String> = readdir_names(&dir)?
            .into_iter()
            .filter(|name| name.ends_with(".md"))
            .collect();
        let existing = if dir_files.is_empty() {
            "无".to_string()
        } else {
            dir_files.join(", ")
        };
        return Err(format!(
            "artifact 不存在：{artifact}.md（该 feature 已有：{existing}）"
        ));
    }
    read_file_at(&file, &artifact, args, Some(&id))
}

pub fn op_write(
    args: &Value,
    workspace: &Path,
    artifact_name: &str,
    stage_opt: Option<&str>,
) -> Result<Value, String> {
    let paths = spec_paths(workspace);
    let artifact = require_artifact(Some(artifact_name))?;
    let content = arg_string(args, "content");
    if content.trim().is_empty() {
        return Err("content required".to_string());
    }
    if let Some(st) = stage_opt {
        if !is_spec_stage(st) {
            return Err(format!("stage 必须是 {}", SPEC_STAGES.join("|")));
        }
    }

    if artifact == "constitution" {
        if let Some(parent) = paths.constitution.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
        }
        fs::write(&paths.constitution, &content)
            .map_err(|e| format!("write {}: {e}", paths.constitution.display()))?;
        let text = fs::read_to_string(&paths.constitution)
            .map_err(|e| format!("read {}: {e}", paths.constitution.display()))?;
        return Ok(json!({
            "ok": true,
            "artifact": "constitution",
            "file": CONSTITUTION_PATH,
            "chars": utf16_len(&text),
            "tokens": estimate_tokens(&text),
            "sections": split_sections(&text),
        }));
    }

    let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
    let file = dir.join(format!("{artifact}.md"));
    let exists = file.exists();
    let mode = match opt_str(args, "mode") {
        Some("replace") => "replace",
        Some("append") => "append",
        Some("overwrite") => "overwrite",
        _ => {
            if exists {
                "replace"
            } else {
                "overwrite"
            }
        }
    };
    let before = if exists {
        fs::read_to_string(&file).map_err(|e| format!("read {}: {e}", file.display()))?
    } else {
        String::new()
    };

    let next = if mode == "append" {
        if !before.is_empty() {
            format!("{}\n\n{}\n", before.trim_end(), content.trim())
        } else {
            format!("{}\n", content.trim())
        }
    } else if mode == "replace" {
        if before.is_empty() {
            return Err(format!(
                "文件不存在：{artifact}.md（首次写入用 mode=overwrite）"
            ));
        }
        let wanted = opt_str(args, "section").map(str::trim).unwrap_or("");
        if wanted.is_empty() {
            return Err("replace 模式需要 section（要整篇替换用 mode=overwrite）".to_string());
        }
        let sections = split_sections(&before);
        let Some(section) = find_section(&sections, wanted) else {
            let anchors: Vec<&str> = sections.iter().map(|s| s.anchor.as_str()).collect();
            return Err(format!(
                "没有这个 section：{wanted}（可用：{}）",
                anchors.join(", ")
            ));
        };
        let lines: Vec<&str> = before.split('\n').collect();
        let trimmed = content.trim();
        let body = if starts_with_h2(trimmed) {
            trimmed.to_string()
        } else {
            format!("## {}\n{trimmed}", section.title)
        };
        let mut out_lines: Vec<&str> = Vec::new();
        out_lines.extend_from_slice(&lines[..section.start - 1]);
        out_lines.push(&body);
        if section.end < lines.len() {
            out_lines.extend_from_slice(&lines[section.end..]);
        }
        out_lines.join("\n")
    } else {
        content
    };

    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    let normalized = if next.ends_with('\n') {
        next
    } else {
        format!("{next}\n")
    };
    fs::write(&file, &normalized).map_err(|e| format!("write {}: {e}", file.display()))?;
    if let Some(st) = stage_opt {
        advance_stage(&paths.specs_dir, &id, st)?;
    }
    let _ = scan_workspace(workspace)?;

    Ok(json!({
        "ok": true,
        "feature": id,
        "artifact": artifact,
        "file": format!("{id}/{artifact}.md"),
        "chars": utf16_len(&normalized),
        "tokens": estimate_tokens(&normalized),
        "sections": split_sections(&normalized),
    }))
}

pub fn op_create(args: &Value, workspace: &Path) -> Result<Value, String> {
    let paths = spec_paths(workspace);
    let tdir = templates_dir(args);
    let name = arg_string(args, "name").trim().to_string();
    if name.is_empty() {
        return Err("name required（feature 的简短名称）".to_string());
    }
    seed_templates(&paths, tdir)?;
    seed_constitution(&paths, tdir)?;

    let existing = list_feature_ids(&paths.specs_dir)?;
    let id = format!("{}-{}", next_feature_id(&existing), feature_slug(&name));
    let dir = paths.specs_dir.join(&id);
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    let spec_file = dir.join("spec.md");
    if spec_file.exists() {
        return Err(format!("feature 已存在：{id}"));
    }

    let template = load_template(&paths, "spec", tdir)?;
    let description = opt_str(args, "description")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&name);
    fs::write(
        &spec_file,
        fill_spec_template(&template, &id, &name, description),
    )
    .map_err(|e| format!("write {}: {e}", spec_file.display()))?;

    let updated_at = mtime_ms(&dir)
        .map(|(_, ms)| ms)
        .unwrap_or_else(|| now_millis_i64() as f64);
    let entry = FeatureEntry {
        id: id.clone(),
        title: name,
        stage: "specify".to_string(),
        dir: format!("specs/{id}"),
        updated_at,
        artifacts: scan_feature(&dir)?,
    };
    write_feature_index(&paths.specs_dir, &entry)?;
    let _ = scan_workspace(workspace)?;
    Ok(json!({ "ok": true, "feature": entry }))
}

pub fn op_write_contract(args: &Value, workspace: &Path) -> Result<Value, String> {
    let paths = spec_paths(workspace);
    let file = arg_string(args, "file").trim().to_string();
    if !is_valid_contract_file(&file) {
        return Err(format!("非法的契约文件：{file}（形如 <name>.md）"));
    }
    let content = arg_string(args, "content");
    if content.trim().is_empty() {
        return Err("content required".to_string());
    }
    let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
    let contracts_dir = dir.join("contracts");
    fs::create_dir_all(&contracts_dir)
        .map_err(|e| format!("mkdir {}: {e}", contracts_dir.display()))?;
    let target = contracts_dir.join(&file);
    let before = if target.exists() {
        fs::read_to_string(&target).map_err(|e| format!("read {}: {e}", target.display()))?
    } else {
        String::new()
    };
    let mode = match opt_str(args, "mode") {
        Some("append") => "append",
        _ => "overwrite",
    };
    let next = if mode == "append" {
        if !before.is_empty() {
            format!("{}\n\n{}\n", before.trim_end(), content.trim())
        } else {
            format!("{}\n", content.trim())
        }
    } else {
        content
    };
    let normalized = if next.ends_with('\n') {
        next
    } else {
        format!("{next}\n")
    };
    fs::write(&target, &normalized).map_err(|e| format!("write {}: {e}", target.display()))?;
    advance_stage(&paths.specs_dir, &id, "plan")?;
    let _ = scan_workspace(workspace)?;

    Ok(json!({
        "ok": true,
        "feature": id,
        "artifact": "contracts",
        "file": format!("{id}/contracts/{file}"),
        "chars": utf16_len(&normalized),
        "tokens": estimate_tokens(&normalized),
        "sections": split_sections(&normalized),
    }))
}

pub fn op_toggle_task(args: &Value, workspace: &Path) -> Result<Value, String> {
    static VALID_TASK_ID: OnceLock<Regex> = OnceLock::new();
    static ALL_TASKS: OnceLock<Regex> = OnceLock::new();
    static OPEN_TASKS: OnceLock<Regex> = OnceLock::new();
    static CHECKBOX: OnceLock<Regex> = OnceLock::new();

    let paths = spec_paths(workspace);
    let task_id = arg_string(args, "taskId").trim().to_uppercase();
    let valid_re = VALID_TASK_ID.get_or_init(|| Regex::new(r"^T\d{3,}$").unwrap());
    if !valid_re.is_match(&task_id) {
        return Err(format!("非法的任务 id：{task_id}（形如 T012）"));
    }
    let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
    let file = dir.join("tasks.md");
    if !file.exists() {
        return Err("tasks.md 不存在（先用 spec::tasks 写任务清单）".to_string());
    }
    let text = fs::read_to_string(&file).map_err(|e| format!("read {}: {e}", file.display()))?;
    let mut lines: Vec<String> = text.split('\n').map(str::to_string).collect();
    let row_re = Regex::new(&format!(r"^\s*- \[( |x|X)\]\s+{task_id}\b")).unwrap();
    let all_re =
        ALL_TASKS.get_or_init(|| Regex::new(r"(?m)^\s*- \[(?: |x|X)\]\s+(T\d+)\b").unwrap());
    let open_re = OPEN_TASKS.get_or_init(|| Regex::new(r"(?m)^\s*- \[ \]\s+T\d+\b").unwrap());
    let box_re = CHECKBOX.get_or_init(|| Regex::new(r"\[( |x|X)\]").unwrap());

    let Some(at) = lines.iter().position(|line| row_re.is_match(line)) else {
        let ids: Vec<&str> = all_re
            .captures_iter(&text)
            .filter_map(|c| c.get(1).map(|m| m.as_str()))
            .collect();
        let suffix = if ids.is_empty() {
            String::new()
        } else {
            format!("（已有：{}）", ids.join(", "))
        };
        return Err(format!("tasks.md 里没有任务 {task_id}{suffix}"));
    };

    let done = args.get("done").and_then(Value::as_bool).unwrap_or(true);
    let replacement = if done { "[x]" } else { "[ ]" };
    lines[at] = box_re.replace(&lines[at], replacement).into_owned();
    let next = lines.join("\n");
    fs::write(&file, &next).map_err(|e| format!("write {}: {e}", file.display()))?;
    advance_stage(&paths.specs_dir, &id, "implement")?;
    let _ = scan_workspace(workspace)?;

    let total = all_re.find_iter(&next).count();
    let remaining = open_re.find_iter(&next).count();
    Ok(json!({
        "ok": true,
        "feature": id,
        "taskId": task_id,
        "done": done,
        "total": total,
        "remaining": remaining,
    }))
}

pub fn op_analyze(args: &Value, workspace: &Path) -> Result<Value, String> {
    static REQ_RE: OnceLock<Regex> = OnceLock::new();
    static ALL_TASKS: OnceLock<Regex> = OnceLock::new();
    static OPEN_TASKS: OnceLock<Regex> = OnceLock::new();

    let paths = spec_paths(workspace);
    let (id, dir) = feature_dir(&paths, opt_str(args, "feature"))?;
    let Some(entry) = scan_feature_entry(&paths.specs_dir, &id)? else {
        return Err(format!("feature 索引失败：{id}"));
    };
    let read_if = |name: &str| -> String {
        let file = dir.join(name);
        fs::read_to_string(file).unwrap_or_default()
    };
    let spec = read_if("spec.md");
    let plan = read_if("plan.md");
    let tasks = read_if("tasks.md");

    let req_re = REQ_RE.get_or_init(|| Regex::new(r"\b(?:FR|SC)-\d{3}\b").unwrap());
    let mut seen_req = HashSet::new();
    let mut requirements = Vec::new();
    for m in req_re.find_iter(&spec) {
        let s = m.as_str().to_string();
        if seen_req.insert(s.clone()) {
            requirements.push(s);
        }
    }
    let uncovered: Vec<String> = requirements
        .iter()
        .filter(|req| !tasks.contains(req.as_str()))
        .cloned()
        .collect();

    let all_re =
        ALL_TASKS.get_or_init(|| Regex::new(r"(?m)^\s*- \[(?: |x|X)\]\s+(T\d+)\b").unwrap());
    let open_re = OPEN_TASKS.get_or_init(|| Regex::new(r"(?m)^\s*- \[ \]\s+T\d+\b").unwrap());
    let ids: Vec<String> = all_re
        .captures_iter(&tasks)
        .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
        .collect();
    let open = open_re.find_iter(&tasks).count();

    let mut findings = Vec::new();
    if spec.is_empty() {
        findings.push("缺少 spec.md".to_string());
    }
    if plan.is_empty() {
        findings.push("缺少 plan.md".to_string());
    }
    if tasks.is_empty() {
        findings.push("缺少 tasks.md".to_string());
    }
    if !uncovered.is_empty() {
        findings.push(format!("未被任务覆盖的需求：{}", uncovered.join(", ")));
    }
    if open > 0 {
        findings.push(format!("还有 {open} 个未完成任务"));
    }

    let fr_count = requirements.iter().filter(|r| r.starts_with("FR-")).count();
    let sc_count = requirements.iter().filter(|r| r.starts_with("SC-")).count();
    let artifacts: Vec<String> = entry.artifacts.into_iter().map(|a| a.id).collect();

    Ok(json!({
        "ok": true,
        "feature": id,
        "stage": entry.stage,
        "artifacts": artifacts,
        "requirements": {
            "fr": fr_count,
            "sc": sc_count,
            "uncovered": uncovered,
        },
        "tasks": {
            "total": ids.len(),
            "open": open,
            "ids": ids,
        },
        "findings": findings,
    }))
}
