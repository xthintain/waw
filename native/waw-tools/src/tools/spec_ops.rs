//! Core spec-kit operations (`index`, `read`, `write`, `create`, `write_contract`,
//! `toggle_task`, `analyze`). Mirrors `tui/src/plugins/spec/service.ts`.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::Utc;
use regex::Regex;
use serde_json::{json, Map, Value};

use super::file_atomic::{scoped_lock, write_bytes_atomic, CrossProcessLock};
use super::result::arg_string;
use super::spec_sections::{
    estimate_tokens, find_section, js_slice_range, section_text, split_sections, starts_with_h2,
    utf16_len,
};
use super::spec_store::{
    advance_stage, ensure_dir_rel, feature_slug, fence_rel, fence_write_rel, is_spec_stage,
    is_valid_artifact_id, is_valid_contract_file, is_valid_feature_id, list_feature_ids,
    load_template, mtime_ms, next_feature_id, now_millis_i64, readdir_names, scan_feature,
    scan_feature_entry, scan_workspace, seed_constitution, seed_templates, spec_paths,
    write_feature_index, FeatureEntry, SpecPaths, CONSTITUTION_PATH, SPECIFY_DIR, SPECS_DIR,
    SPEC_STAGES,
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
    let dir = fence_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{id}"))?;
    if !dir.exists() {
        let known = list_feature_ids(paths).unwrap_or_default();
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

fn acquire_spec_lock(workspace: &Path) -> Result<CrossProcessLock, String> {
    let lock_path = fence_write_rel(workspace, &format!("{SPECIFY_DIR}/spec.lock"))?;
    CrossProcessLock::acquire(&lock_path)
}

pub fn op_index(args: &Value, workspace: &Path) -> Result<Value, String> {
    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let feature = opt_str(args, "feature").filter(|s| !s.is_empty());
    if let Some(f) = feature {
        let (id, _) = feature_dir(&paths, Some(f))?;
        let Some(entry) = scan_feature_entry(&paths, &id)? else {
            return Err(format!("feature 索引失败：{id}"));
        };
        return Ok(json!({ "ok": true, "index": entry }));
    }
    let idx = scan_workspace(workspace)?;
    Ok(json!({ "ok": true, "index": idx }))
}

pub fn op_read(args: &Value, workspace: &Path) -> Result<Value, String> {
    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let artifact = require_artifact(opt_str(args, "artifact"))?;
    let tdir = templates_dir(args);

    if artifact == "constitution" {
        seed_constitution(&paths, tdir)?;
        let file = fence_rel(&paths.workspace_root, CONSTITUTION_PATH)?;
        return read_file_at(&file, "constitution", args, None);
    }

    if artifact == "contracts" {
        let (id, _) = feature_dir(&paths, opt_str(args, "feature"))?;
        let contracts_rel = format!("{SPECS_DIR}/{id}/contracts");
        let contracts_dir = fence_rel(&paths.workspace_root, &contracts_rel)?;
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
        let target = fence_rel(&paths.workspace_root, &format!("{contracts_rel}/{file}"))?;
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
    let file = fence_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{id}/{artifact}.md"))?;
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
    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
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
        ensure_dir_rel(&paths.workspace_root, &format!("{SPECIFY_DIR}/memory"))?;
        let target = fence_write_rel(&paths.workspace_root, CONSTITUTION_PATH)?;
        write_bytes_atomic(&target, content.as_bytes())?;
        let text = fs::read_to_string(&target)
            .map_err(|e| format!("read {}: {e}", target.display()))?;
        return Ok(json!({
            "ok": true,
            "artifact": "constitution",
            "file": CONSTITUTION_PATH,
            "chars": utf16_len(&text),
            "tokens": estimate_tokens(&text),
            "sections": split_sections(&text),
        }));
    }

    let (id, _) = feature_dir(&paths, opt_str(args, "feature"))?;
    let dir_rel = format!("{SPECS_DIR}/{id}");
    let file = fence_write_rel(&paths.workspace_root, &format!("{dir_rel}/{artifact}.md"))?;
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

    ensure_dir_rel(&paths.workspace_root, &dir_rel)?;
    let normalized = if next.ends_with('\n') {
        next
    } else {
        format!("{next}\n")
    };
    write_bytes_atomic(&file, normalized.as_bytes())?;
    if let Some(st) = stage_opt {
        advance_stage(&paths, &id, st)?;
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
    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let tdir = templates_dir(args);
    let name = arg_string(args, "name").trim().to_string();
    if name.is_empty() {
        return Err("name required（feature 的简短名称）".to_string());
    }
    seed_templates(&paths, tdir)?;
    seed_constitution(&paths, tdir)?;

    let existing = list_feature_ids(&paths)?;
    let id = format!("{}-{}", next_feature_id(&existing), feature_slug(&name));
    let dir_rel = format!("{SPECS_DIR}/{id}");
    let dir = ensure_dir_rel(&paths.workspace_root, &dir_rel)?;
    let spec_file = fence_write_rel(&paths.workspace_root, &format!("{dir_rel}/spec.md"))?;
    if spec_file.exists() {
        return Err(format!("feature 已存在：{id}"));
    }

    let template = load_template(&paths, "spec", tdir)?;
    let description = opt_str(args, "description")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&name);
    write_bytes_atomic(
        &spec_file,
        fill_spec_template(&template, &id, &name, description).as_bytes(),
    )?;

    let updated_at = mtime_ms(&dir)
        .map(|(_, ms)| ms)
        .unwrap_or_else(|| now_millis_i64() as f64);
    let entry = FeatureEntry {
        id: id.clone(),
        title: name,
        stage: "specify".to_string(),
        dir: format!("specs/{id}"),
        updated_at,
        artifacts: scan_feature(&paths, &id)?,
    };
    write_feature_index(&paths, &entry)?;
    let _ = scan_workspace(workspace)?;
    Ok(json!({ "ok": true, "feature": entry }))
}

pub fn op_write_contract(args: &Value, workspace: &Path) -> Result<Value, String> {
    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let file = arg_string(args, "file").trim().to_string();
    if !is_valid_contract_file(&file) {
        return Err(format!("非法的契约文件：{file}（形如 <name>.md）"));
    }
    let content = arg_string(args, "content");
    if content.trim().is_empty() {
        return Err("content required".to_string());
    }
    let (id, _) = feature_dir(&paths, opt_str(args, "feature"))?;
    let contracts_rel = format!("{SPECS_DIR}/{id}/contracts");
    ensure_dir_rel(&paths.workspace_root, &contracts_rel)?;
    let target = fence_write_rel(&paths.workspace_root, &format!("{contracts_rel}/{file}"))?;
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
    write_bytes_atomic(&target, normalized.as_bytes())?;
    advance_stage(&paths, &id, "plan")?;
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

    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let task_id = arg_string(args, "taskId").trim().to_uppercase();
    let valid_re = VALID_TASK_ID.get_or_init(|| Regex::new(r"^T\d{3,}$").unwrap());
    if !valid_re.is_match(&task_id) {
        return Err(format!("非法的任务 id：{task_id}（形如 T012）"));
    }
    let (id, _) = feature_dir(&paths, opt_str(args, "feature"))?;
    let file = fence_write_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{id}/tasks.md"))?;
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
    write_bytes_atomic(&file, next.as_bytes())?;
    advance_stage(&paths, &id, "implement")?;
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

    let _lock = scoped_lock("spec", workspace, "workspace");
    let _guard = _lock.lock().unwrap_or_else(|e| e.into_inner());
    let _xlock = acquire_spec_lock(workspace)?;
    let paths = spec_paths(workspace)?;
    let (id, _) = feature_dir(&paths, opt_str(args, "feature"))?;
    let Some(entry) = scan_feature_entry(&paths, &id)? else {
        return Err(format!("feature 索引失败：{id}"));
    };
    let read_if = |name: &str| -> Result<String, String> {
        let file = fence_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{id}/{name}"))?;
        if !file.exists() {
            return Ok(String::new());
        }
        fs::read_to_string(file).map_err(|e| format!("read {name}: {e}"))
    };
    let spec = read_if("spec.md")?;
    let plan = read_if("plan.md")?;
    let tasks = read_if("tasks.md")?;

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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::thread;

    fn temp_dir(tag: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("waw-spec-ops-{tag}-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn op_create_accepts_external_templates_dir() {
        let root = temp_dir("ext-tpl");
        let ws = root.join("ws");
        let tpl = root.join("host-templates");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&tpl).unwrap();
        fs::write(
            tpl.join("spec-template.md"),
            "# HOST SPEC: [FEATURE NAME]\nID=[###-feature-name]\nDESC=<用户描述>\n",
        )
        .unwrap();
        let res = op_create(
            &json!({ "name": "Alpha", "description": "ext test", "__templatesDir": tpl.to_string_lossy() }),
            &ws,
        )
        .unwrap();
        assert_eq!(res["ok"], true);
        let spec = fs::read_to_string(ws.join("specs/001-alpha/spec.md")).unwrap();
        assert!(spec.contains("# HOST SPEC: Alpha"), "got: {spec}");
        assert!(spec.contains("ID=001-alpha"));
        assert!(spec.contains("DESC=ext test"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn concurrent_op_toggle_task_preserves_both_updates_without_tmp() {
        let ws = temp_dir("concurrent");
        op_create(&json!({ "name": "Race" }), &ws).unwrap();
        op_write(
            &json!({ "feature": "001-race", "mode": "overwrite", "content": "- [ ] T001 first\n- [ ] T002 second\n" }),
            &ws,
            "tasks",
            Some("tasks"),
        )
        .unwrap();
        let ws1 = ws.clone();
        let ws2 = ws.clone();
        let t1 = thread::spawn(move || op_toggle_task(&json!({ "feature": "001-race", "taskId": "T001", "done": true }), &ws1));
        let t2 = thread::spawn(move || op_toggle_task(&json!({ "feature": "001-race", "taskId": "T002", "done": true }), &ws2));
        t1.join().unwrap().unwrap();
        t2.join().unwrap().unwrap();

        let text = fs::read_to_string(ws.join("specs/001-race/tasks.md")).unwrap();
        assert!(text.contains("- [x] T001 first"), "got: {text}");
        assert!(text.contains("- [x] T002 second"), "got: {text}");
        let has_tmp = fs::read_dir(ws.join("specs/001-race"))
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.path().extension().and_then(|x| x.to_str()) == Some("tmp"));
        assert!(!has_tmp, "leftover .tmp file found");
        let _ = fs::remove_dir_all(&ws);
    }
}
