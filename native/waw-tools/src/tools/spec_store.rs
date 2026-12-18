//! Disk layout, template seeding and derived JSON indexing for `spec::*`.
//!
//! Mirrors `tui/src/plugins/spec/{store,templates}.ts`. Every read derives its
//! answer directly from disk; `index.json` files are written as derived caches.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};

use super::spec_sections::{
    estimate_tokens, first_heading, split_sections, strip_heading_prefix, utf16_len, DocSection,
};

pub const SPECIFY_DIR: &str = ".specify";
pub const SPECS_DIR: &str = "specs";
pub const CONSTITUTION_PATH: &str = ".specify/memory/constitution.md";

pub const SPEC_STAGES: &[&str] = &[
    "specify",
    "clarify",
    "plan",
    "tasks",
    "analyze",
    "implement",
    "verify",
];

const KNOWN_ARTIFACT_ORDER: &[&str] = &[
    "spec",
    "plan",
    "research",
    "data-model",
    "quickstart",
    "tests",
    "tasks",
    "checklist",
    "verify",
];

const TEMPLATE_SPEC: &str = include_str!("../../../../tui/templates/spec-kit/spec-template.md");
const TEMPLATE_PLAN: &str = include_str!("../../../../tui/templates/spec-kit/plan-template.md");
const TEMPLATE_TASKS: &str = include_str!("../../../../tui/templates/spec-kit/tasks-template.md");
const TEMPLATE_CHECKLIST: &str =
    include_str!("../../../../tui/templates/spec-kit/checklist-template.md");
const TEMPLATE_CONSTITUTION: &str =
    include_str!("../../../../tui/templates/spec-kit/constitution-template.md");

#[derive(Debug, Clone, Serialize)]
pub struct ArtifactEntry {
    pub id: String,
    pub file: String,
    pub title: String,
    pub chars: usize,
    pub tokens: usize,
    pub sections: Option<Vec<DocSection>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureEntry {
    pub id: String,
    pub title: String,
    pub stage: String,
    pub dir: String,
    pub updated_at: f64,
    pub artifacts: Vec<ArtifactEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFeatureRow {
    pub id: String,
    pub title: String,
    pub stage: String,
    pub dir: String,
    pub updated_at: i64,
    pub artifact_count: usize,
    pub tokens: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIndex {
    pub version: u32,
    pub updated_at: i64,
    pub features: Vec<WorkspaceFeatureRow>,
}

pub struct SpecPaths {
    pub specs_dir: PathBuf,
    pub specify_dir: PathBuf,
    pub constitution: PathBuf,
}

pub fn spec_paths(workspace_root: &Path) -> SpecPaths {
    SpecPaths {
        specs_dir: workspace_root.join(SPECS_DIR),
        specify_dir: workspace_root.join(SPECIFY_DIR),
        constitution: workspace_root
            .join(SPECIFY_DIR)
            .join("memory")
            .join("constitution.md"),
    }
}

pub fn is_spec_stage(value: &str) -> bool {
    SPEC_STAGES.contains(&value)
}

pub fn is_valid_feature_id(id: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\d{3}-[a-z0-9][a-z0-9-]*$").unwrap())
        .is_match(id)
}

pub fn is_valid_artifact_id(id: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]*$").unwrap())
        .is_match(id)
}

pub fn is_valid_contract_file(file: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9][a-z0-9-]*\.md$").unwrap())
        .is_match(file)
}

pub fn feature_slug(name: &str) -> String {
    static NON_ASCII: OnceLock<Regex> = OnceLock::new();
    let re = NON_ASCII.get_or_init(|| Regex::new(r"[^a-z0-9]+").unwrap());
    let lowered = name.to_lowercase();
    let replaced = re.replace_all(&lowered, "-");
    let trimmed = replaced.trim_matches('-');
    let sliced: String = trimmed.chars().take(48).collect();
    if sliced.is_empty() {
        "feature".to_string()
    } else {
        sliced
    }
}

pub fn next_feature_id(existing: &[String]) -> String {
    let max = existing
        .iter()
        .filter_map(|id| id.get(0..3)?.parse::<u32>().ok())
        .fold(0u32, u32::max);
    format!("{:03}", max + 1)
}

pub fn now_millis_i64() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn mtime_ms(path: &Path) -> Option<(bool, f64)> {
    let meta = fs::metadata(path).ok()?;
    let ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    Some((meta.is_dir(), ms))
}

pub fn readdir_names(dir: &Path) -> Result<Vec<String>, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("readdir {}: {e}", dir.display()))?;
    let mut names = Vec::new();
    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            names.push(name.to_string());
        }
    }
    Ok(names)
}

fn shipped_template(name: &str, templates_dir: Option<&Path>) -> Option<String> {
    if let Some(dir) = templates_dir {
        let candidate = dir.join(format!("{name}-template.md"));
        if candidate.is_file() {
            if let Ok(text) = fs::read_to_string(&candidate) {
                return Some(text);
            }
        }
    }
    match name {
        "spec" => Some(TEMPLATE_SPEC.to_string()),
        "plan" => Some(TEMPLATE_PLAN.to_string()),
        "tasks" => Some(TEMPLATE_TASKS.to_string()),
        "checklist" => Some(TEMPLATE_CHECKLIST.to_string()),
        "constitution" => Some(TEMPLATE_CONSTITUTION.to_string()),
        _ => None,
    }
}

pub fn load_template(
    paths: &SpecPaths,
    name: &str,
    templates_dir: Option<&Path>,
) -> Result<String, String> {
    let local = paths
        .specify_dir
        .join("templates")
        .join(format!("{name}-template.md"));
    if local.exists() {
        return fs::read_to_string(&local)
            .map_err(|e| format!("read {}: {e}", local.display()));
    }
    Ok(shipped_template(name, templates_dir).unwrap_or_default())
}

pub fn seed_templates(paths: &SpecPaths, templates_dir: Option<&Path>) -> Result<(), String> {
    let dir = paths.specify_dir.join("templates");
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    for name in ["spec", "plan", "tasks", "checklist", "constitution"] {
        let target = dir.join(format!("{name}-template.md"));
        if target.exists() {
            continue;
        }
        if let Some(text) = shipped_template(name, templates_dir) {
            fs::write(&target, text).map_err(|e| format!("write {}: {e}", target.display()))?;
        }
    }
    Ok(())
}

pub fn seed_constitution(paths: &SpecPaths, templates_dir: Option<&Path>) -> Result<(), String> {
    if paths.constitution.exists() {
        return Ok(());
    }
    let text = load_template(paths, "constitution", templates_dir)?;
    if let Some(parent) = paths.constitution.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    fs::write(&paths.constitution, text)
        .map_err(|e| format!("write {}: {e}", paths.constitution.display()))
}

fn read_artifact(dir: &Path, file: &str, id: &str) -> Result<Option<ArtifactEntry>, String> {
    let abs = dir.join(file);
    let Some((is_dir, _)) = mtime_ms(&abs) else {
        return Ok(None);
    };
    if is_dir {
        let mut files = readdir_names(&abs)?;
        files.sort();
        return Ok(Some(ArtifactEntry {
            id: id.to_string(),
            file: format!("{file}/"),
            title: id.to_string(),
            chars: 0,
            tokens: 0,
            sections: None,
            files: Some(files),
        }));
    }
    let text = fs::read_to_string(&abs).map_err(|e| format!("read {}: {e}", abs.display()))?;
    let title = first_heading(&text)
        .map(|h| strip_heading_prefix(&h))
        .unwrap_or_else(|| id.to_string());
    Ok(Some(ArtifactEntry {
        id: id.to_string(),
        file: file.to_string(),
        title,
        chars: utf16_len(&text),
        tokens: estimate_tokens(&text),
        sections: Some(split_sections(&text)),
        files: None,
    }))
}

pub fn scan_feature(dir: &Path) -> Result<Vec<ArtifactEntry>, String> {
    let mut entries = Vec::new();
    for &id in KNOWN_ARTIFACT_ORDER {
        if let Some(found) = read_artifact(dir, &format!("{id}.md"), id)? {
            entries.push(found);
        }
    }
    if let Some((true, _)) = mtime_ms(&dir.join("contracts")) {
        if let Some(found) = read_artifact(dir, "contracts", "contracts")? {
            entries.push(found);
        }
    }
    let mut names = readdir_names(dir)?;
    names.sort();
    for name in names {
        if !name.ends_with(".md") {
            continue;
        }
        let id = &name[..name.len() - 3];
        if KNOWN_ARTIFACT_ORDER.contains(&id) {
            continue;
        }
        if let Some(found) = read_artifact(dir, &name, id)? {
            entries.push(found);
        }
    }
    Ok(entries)
}

fn read_stage(dir: &Path) -> String {
    let file = dir.join("index.json");
    if let Ok(text) = fs::read_to_string(&file) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(stage) = value.get("stage").and_then(Value::as_str) {
                if is_spec_stage(stage) {
                    return stage.to_string();
                }
            }
        }
    }
    "specify".to_string()
}

pub fn write_feature_index(specs_dir: &Path, entry: &FeatureEntry) -> Result<(), String> {
    let body = json!({
        "version": 1,
        "id": entry.id,
        "title": entry.title,
        "stage": entry.stage,
        "updatedAt": entry.updated_at.round() as i64,
        "artifacts": entry.artifacts,
    });
    let text = serde_json::to_string_pretty(&body)
        .map_err(|e| format!("json encode failed: {e}"))?;
    let target = specs_dir.join(&entry.id).join("index.json");
    fs::write(&target, format!("{text}\n"))
        .map_err(|e| format!("write {}: {e}", target.display()))
}

pub fn write_workspace_index(paths: &SpecPaths, index: &WorkspaceIndex) -> Result<(), String> {
    fs::create_dir_all(&paths.specify_dir)
        .map_err(|e| format!("mkdir {}: {e}", paths.specify_dir.display()))?;
    let text = serde_json::to_string_pretty(index)
        .map_err(|e| format!("json encode failed: {e}"))?;
    let target = paths.specify_dir.join("index.json");
    fs::write(&target, format!("{text}\n"))
        .map_err(|e| format!("write {}: {e}", target.display()))
}

pub fn scan_feature_entry(specs_dir: &Path, id: &str) -> Result<Option<FeatureEntry>, String> {
    if !is_valid_feature_id(id) {
        return Ok(None);
    }
    let dir = specs_dir.join(id);
    let Some((_, mtime)) = mtime_ms(&dir) else {
        return Ok(None);
    };
    let artifacts = scan_feature(&dir)?;
    let title = artifacts
        .iter()
        .find(|a| a.id == "spec")
        .map(|a| a.title.clone())
        .unwrap_or_else(|| id.to_string());
    let entry = FeatureEntry {
        id: id.to_string(),
        title,
        stage: read_stage(&dir),
        dir: format!("{SPECS_DIR}/{id}"),
        updated_at: mtime,
        artifacts,
    };
    write_feature_index(specs_dir, &entry)?;
    Ok(Some(entry))
}

pub fn list_feature_ids(specs_dir: &Path) -> Result<Vec<String>, String> {
    if !specs_dir.exists() {
        return Ok(Vec::new());
    }
    let mut stamped: Vec<(String, f64)> = readdir_names(specs_dir)?
        .into_iter()
        .filter(|name| is_valid_feature_id(name))
        .map(|id| {
            let at = mtime_ms(&specs_dir.join(&id)).map(|(_, ms)| ms).unwrap_or(0.0);
            (id, at)
        })
        .collect();
    stamped.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    Ok(stamped.into_iter().map(|(id, _)| id).collect())
}

pub fn scan_workspace(workspace_root: &Path) -> Result<WorkspaceIndex, String> {
    let paths = spec_paths(workspace_root);
    let ids = list_feature_ids(&paths.specs_dir)?;
    let mut features = Vec::new();
    for id in ids {
        let Some(entry) = scan_feature_entry(&paths.specs_dir, &id)? else {
            continue;
        };
        let tokens: usize = entry.artifacts.iter().map(|a| a.tokens).sum();
        features.push(WorkspaceFeatureRow {
            id: entry.id,
            title: entry.title,
            stage: entry.stage,
            dir: entry.dir,
            updated_at: entry.updated_at.round() as i64,
            artifact_count: entry.artifacts.len(),
            tokens,
        });
    }
    let index = WorkspaceIndex {
        version: 1,
        updated_at: now_millis_i64(),
        features,
    };
    write_workspace_index(&paths, &index)?;
    Ok(index)
}

pub fn advance_stage(specs_dir: &Path, id: &str, stage: &str) -> Result<(), String> {
    let Some(mut entry) = scan_feature_entry(specs_dir, id)? else {
        return Ok(());
    };
    let next_idx = SPEC_STAGES.iter().position(|&s| s == stage);
    let cur_idx = SPEC_STAGES.iter().position(|&s| s == entry.stage);
    if let (Some(n), Some(c)) = (next_idx, cur_idx) {
        if n <= c {
            return Ok(());
        }
    } else {
        return Ok(());
    }
    entry.stage = stage.to_string();
    write_feature_index(specs_dir, &entry)
}
