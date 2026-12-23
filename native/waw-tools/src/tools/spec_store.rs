//! Disk layout, template seeding and derived JSON indexing for `spec::*`.
//!
//! Mirrors `tui/src/plugins/spec/{store,templates}.ts`. Every read derives its
//! answer directly from disk; `index.json` files are written as derived caches.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};

use super::file_atomic::write_bytes_atomic;
use super::path_fence::reject_symlink_target;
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
    pub workspace_root: PathBuf,
    pub specs_dir: PathBuf,
    #[allow(dead_code)]
    pub specify_dir: PathBuf,
    pub constitution: PathBuf,
}

fn reject_unsafe_rel(rel: &str) -> Result<(), String> {
    if rel.trim().is_empty() {
        return Err("spec path must not be empty".to_string());
    }
    let bytes = rel.as_bytes();
    if rel.starts_with("\\\\")
        || rel.starts_with('/')
        || rel.starts_with('\\')
        || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
    {
        return Err(format!("path escapes workspace root: {rel}"));
    }
    if rel.split(['/', '\\']).any(|seg| seg == "..") {
        return Err(format!("path escapes workspace root: {rel}"));
    }
    let candidate = Path::new(rel);
    if candidate.is_absolute() || candidate.has_root() {
        return Err(format!("path escapes workspace root: {rel}"));
    }
    for component in candidate.components() {
        match component {
            Component::ParentDir | Component::Prefix(_) | Component::RootDir => {
                return Err(format!("path escapes workspace root: {rel}"));
            }
            Component::CurDir | Component::Normal(_) => {}
        }
    }
    Ok(())
}

/// Resolve a workspace-relative spec path inside `workspace`, refusing traversal
/// or symlinks escaping the workspace root.
pub fn fence_rel(workspace: &Path, rel: &str) -> Result<PathBuf, String> {
    reject_unsafe_rel(rel)?;
    super::fs::resolve_against_root(workspace, rel)
}

/// Resolve a workspace-relative spec write target, also refusing any symlink
/// component within `rel` (even if its destination stays inside `workspace`).
pub fn fence_write_rel(workspace: &Path, rel: &str) -> Result<PathBuf, String> {
    let mut prefix = String::new();
    for part in rel.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if !prefix.is_empty() {
            prefix.push('/');
        }
        prefix.push_str(part);
        let resolved = fence_rel(workspace, &prefix)?;
        reject_symlink_target(&resolved)?;
    }
    let target = fence_rel(workspace, rel)?;
    reject_symlink_target(&target)?;
    Ok(target)
}

/// Ensure a workspace-relative spec directory exists without traversing or
/// creating through symlinks.
pub fn ensure_dir_rel(workspace: &Path, rel: &str) -> Result<PathBuf, String> {
    let dir = fence_write_rel(workspace, rel)?;
    if let Ok(meta) = fs::symlink_metadata(&dir) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "refusing to write through symlink: {}",
                dir.display()
            ));
        }
        if !meta.is_dir() {
            return Err(format!("expected directory: {}", dir.display()));
        }
    }
    fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    Ok(dir)
}

pub fn spec_paths(workspace_root: &Path) -> Result<SpecPaths, String> {
    Ok(SpecPaths {
        workspace_root: workspace_root.to_path_buf(),
        specs_dir: fence_rel(workspace_root, SPECS_DIR)?,
        specify_dir: fence_rel(workspace_root, SPECIFY_DIR)?,
        constitution: fence_rel(workspace_root, CONSTITUTION_PATH)?,
    })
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
    let local_rel = format!("{SPECIFY_DIR}/templates/{name}-template.md");
    let local = fence_rel(&paths.workspace_root, &local_rel)?;
    if local.exists() {
        return fs::read_to_string(&local)
            .map_err(|e| format!("read {}: {e}", local.display()));
    }
    Ok(shipped_template(name, templates_dir).unwrap_or_default())
}

pub fn seed_templates(paths: &SpecPaths, templates_dir: Option<&Path>) -> Result<(), String> {
    let dir_rel = format!("{SPECIFY_DIR}/templates");
    ensure_dir_rel(&paths.workspace_root, &dir_rel)?;
    for name in ["spec", "plan", "tasks", "checklist", "constitution"] {
        let target_rel = format!("{dir_rel}/{name}-template.md");
        let target = fence_write_rel(&paths.workspace_root, &target_rel)?;
        if target.exists() {
            continue;
        }
        if let Some(text) = shipped_template(name, templates_dir) {
            write_bytes_atomic(&target, text.as_bytes())?;
        }
    }
    Ok(())
}

pub fn seed_constitution(paths: &SpecPaths, templates_dir: Option<&Path>) -> Result<(), String> {
    let target = fence_write_rel(&paths.workspace_root, CONSTITUTION_PATH)?;
    if paths.constitution.exists() {
        return Ok(());
    }
    let text = load_template(paths, "constitution", templates_dir)?;
    ensure_dir_rel(&paths.workspace_root, &format!("{SPECIFY_DIR}/memory"))?;
    write_bytes_atomic(&target, text.as_bytes())
}

fn read_artifact(
    workspace: &Path,
    dir_rel: &str,
    file: &str,
    id: &str,
) -> Result<Option<ArtifactEntry>, String> {
    let abs = fence_rel(workspace, &format!("{dir_rel}/{file}"))?;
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

pub fn scan_feature(paths: &SpecPaths, id: &str) -> Result<Vec<ArtifactEntry>, String> {
    let dir_rel = format!("{SPECS_DIR}/{id}");
    let dir = fence_rel(&paths.workspace_root, &dir_rel)?;
    let mut entries = Vec::new();
    for &artifact_id in KNOWN_ARTIFACT_ORDER {
        if let Some(found) = read_artifact(
            &paths.workspace_root,
            &dir_rel,
            &format!("{artifact_id}.md"),
            artifact_id,
        )? {
            entries.push(found);
        }
    }
    let contracts_abs = fence_rel(&paths.workspace_root, &format!("{dir_rel}/contracts"))?;
    if let Some((true, _)) = mtime_ms(&contracts_abs) {
        if let Some(found) = read_artifact(&paths.workspace_root, &dir_rel, "contracts", "contracts")?
        {
            entries.push(found);
        }
    }
    let mut names = readdir_names(&dir)?;
    names.sort();
    for name in names {
        if !name.ends_with(".md") {
            continue;
        }
        let artifact_id = &name[..name.len() - 3];
        if KNOWN_ARTIFACT_ORDER.contains(&artifact_id) {
            continue;
        }
        if let Some(found) = read_artifact(&paths.workspace_root, &dir_rel, &name, artifact_id)? {
            entries.push(found);
        }
    }
    Ok(entries)
}

fn read_stage(workspace: &Path, id: &str) -> Result<String, String> {
    let file = fence_rel(workspace, &format!("{SPECS_DIR}/{id}/index.json"))?;
    if let Ok(text) = fs::read_to_string(&file) {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(stage) = value.get("stage").and_then(Value::as_str) {
                if is_spec_stage(stage) {
                    return Ok(stage.to_string());
                }
            }
        }
    }
    Ok("specify".to_string())
}

/// Compare an existing `specs/<id>/index.json` against the newly built payload,
/// intentionally excluding `updatedAt` so `scan_workspace` does not rewrite
/// unchanged feature index files and bump their directory mtimes.
fn feature_index_unchanged(existing: &str, expected: &Value) -> bool {
    let Ok(mut cur) = serde_json::from_str::<Value>(existing) else {
        return false;
    };
    let (Some(cur_obj), Some(exp_obj)) = (cur.as_object_mut(), expected.as_object()) else {
        return false;
    };
    let mut exp_cmp = exp_obj.clone();
    cur_obj.remove("updatedAt");
    exp_cmp.remove("updatedAt");
    cur_obj == &exp_cmp
}

pub fn write_feature_index(paths: &SpecPaths, entry: &FeatureEntry) -> Result<(), String> {
    if !is_valid_feature_id(&entry.id) {
        return Err(format!("invalid feature id: {}", entry.id));
    }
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
    let dir_rel = format!("{SPECS_DIR}/{}", entry.id);
    ensure_dir_rel(&paths.workspace_root, &dir_rel)?;
    let target = fence_write_rel(&paths.workspace_root, &format!("{dir_rel}/index.json"))?;
    let payload = format!("{text}\n");
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if !meta.file_type().is_symlink() && meta.is_file() {
            if let Ok(existing) = fs::read_to_string(&target) {
                if existing == payload || feature_index_unchanged(&existing, &body) {
                    return Ok(());
                }
            }
        }
    }
    write_bytes_atomic(&target, payload.as_bytes())
}

pub fn write_workspace_index(paths: &SpecPaths, index: &WorkspaceIndex) -> Result<(), String> {
    ensure_dir_rel(&paths.workspace_root, SPECIFY_DIR)?;
    let text = serde_json::to_string_pretty(index)
        .map_err(|e| format!("json encode failed: {e}"))?;
    let target = fence_write_rel(&paths.workspace_root, &format!("{SPECIFY_DIR}/index.json"))?;
    write_bytes_atomic(&target, format!("{text}\n").as_bytes())
}

pub fn scan_feature_entry(paths: &SpecPaths, id: &str) -> Result<Option<FeatureEntry>, String> {
    if !is_valid_feature_id(id) {
        return Ok(None);
    }
    let dir = fence_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{id}"))?;
    let Some((_, mtime)) = mtime_ms(&dir) else {
        return Ok(None);
    };
    let artifacts = scan_feature(paths, id)?;
    let title = artifacts
        .iter()
        .find(|a| a.id == "spec")
        .map(|a| a.title.clone())
        .unwrap_or_else(|| id.to_string());
    let entry = FeatureEntry {
        id: id.to_string(),
        title,
        stage: read_stage(&paths.workspace_root, id)?,
        dir: format!("{SPECS_DIR}/{id}"),
        updated_at: mtime,
        artifacts,
    };
    write_feature_index(paths, &entry)?;
    Ok(Some(entry))
}

pub fn list_feature_ids(paths: &SpecPaths) -> Result<Vec<String>, String> {
    let specs_dir = &paths.specs_dir;
    if !specs_dir.exists() {
        return Ok(Vec::new());
    }
    let mut stamped: Vec<(String, f64)> = Vec::new();
    for name in readdir_names(specs_dir)? {
        if !is_valid_feature_id(&name) {
            continue;
        }
        let dir = fence_rel(&paths.workspace_root, &format!("{SPECS_DIR}/{name}"))?;
        let at = mtime_ms(&dir).map(|(_, ms)| ms).unwrap_or(0.0);
        stamped.push((name, at));
    }
    stamped.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    Ok(stamped.into_iter().map(|(id, _)| id).collect())
}

pub fn scan_workspace(workspace_root: &Path) -> Result<WorkspaceIndex, String> {
    let paths = spec_paths(workspace_root)?;
    let ids = list_feature_ids(&paths)?;
    let mut features = Vec::new();
    for id in ids {
        let Some(entry) = scan_feature_entry(&paths, &id)? else {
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

pub fn advance_stage(paths: &SpecPaths, id: &str, stage: &str) -> Result<(), String> {
    let Some(mut entry) = scan_feature_entry(paths, id)? else {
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
    write_feature_index(paths, &entry)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn temp_pair(tag: &str) -> (PathBuf, PathBuf) {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let base = std::env::temp_dir().join(format!(
            "waw-spec-store-{tag}-{}-{n}",
            std::process::id()
        ));
        let ws = base.join("ws");
        let outside = base.join("outside");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&outside).unwrap();
        (ws, outside)
    }

    fn make_dir_link(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).unwrap();
            true
        }
        #[cfg(windows)]
        {
            match std::os::windows::fs::symlink_dir(target, link) {
                Ok(()) => true,
                Err(err) if err.raw_os_error() == Some(1314) => false,
                Err(err) => panic!("symlink_dir failed: {err}"),
            }
        }
    }

    fn make_file_link(target: &Path, link: &Path) -> bool {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link).unwrap();
            true
        }
        #[cfg(windows)]
        {
            match std::os::windows::fs::symlink_file(target, link) {
                Ok(()) => true,
                Err(err) if err.raw_os_error() == Some(1314) => false,
                Err(err) => panic!("symlink_file failed: {err}"),
            }
        }
    }

    #[test]
    fn fence_rel_rejects_traversal_and_absolute_paths() {
        let (ws, _) = temp_pair("reject-rel");
        for bad in [
            "",
            "   ",
            "../outside",
            "specs/../../outside",
            "/etc/passwd",
            "\\Windows\\System32",
            "\\\\server\\share\\file",
            "C:\\Windows\\win.ini",
            "C:relative",
        ] {
            assert!(fence_rel(&ws, bad).is_err(), "expected err for {bad:?}");
        }
        let _ = fs::remove_dir_all(ws.parent().unwrap());
    }

    #[test]
    fn rejects_symlinked_spec_directories_and_files() {
        let (ws, outside) = temp_pair("symlinks");
        let ext_file = outside.join("secret.md");
        fs::write(&ext_file, "# Secret\n").unwrap();

        // 1. Symlinked specs/
        if make_dir_link(&outside, &ws.join("specs")) {
            assert!(spec_paths(&ws).is_err());
            fs::remove_dir(ws.join("specs")).unwrap();
        } else {
            let _ = fs::remove_dir_all(ws.parent().unwrap());
            return;
        }

        // 2. Symlinked .specify/
        assert!(make_dir_link(&outside, &ws.join(".specify")));
        assert!(spec_paths(&ws).is_err());
        fs::remove_dir(ws.join(".specify")).unwrap();

        // 3. Symlinked .specify/templates/
        fs::create_dir_all(ws.join(".specify")).unwrap();
        assert!(make_dir_link(&outside, &ws.join(".specify/templates")));
        let paths = spec_paths(&ws).unwrap();
        assert!(seed_templates(&paths, None).is_err());
        assert!(load_template(&paths, "spec", None).is_err());
        fs::remove_dir(ws.join(".specify/templates")).unwrap();

        // 4. Symlinked specs/001-x/
        fs::create_dir_all(ws.join("specs")).unwrap();
        assert!(make_dir_link(&outside, &ws.join("specs/001-x")));
        assert!(scan_feature_entry(&paths, "001-x").is_err());
        assert!(fence_write_rel(&ws, "specs/001-x/spec.md").is_err());
        fs::remove_dir(ws.join("specs/001-x")).unwrap();

        // 5. Symlinked specs/001-x/contracts/
        fs::create_dir_all(ws.join("specs/001-x")).unwrap();
        assert!(make_dir_link(&outside, &ws.join("specs/001-x/contracts")));
        assert!(scan_feature(&paths, "001-x").is_err());
        assert!(ensure_dir_rel(&ws, "specs/001-x/contracts").is_err());
        fs::remove_dir(ws.join("specs/001-x/contracts")).unwrap();

        // 6. Symlinked specs/001-x/spec.md
        assert!(make_file_link(&ext_file, &ws.join("specs/001-x/spec.md")));
        assert!(scan_feature(&paths, "001-x").is_err());
        assert!(fence_write_rel(&ws, "specs/001-x/spec.md").is_err());

        let _ = fs::remove_dir_all(ws.parent().unwrap());
    }

    #[test]
    fn scan_workspace_preserves_order_without_bumping_unchanged_feature_mtime() {
        let (ws, _) = temp_pair("mtime-order");
        let f1 = ws.join("specs/001-digest-engine");
        let f2 = ws.join("specs/002-feature");
        fs::create_dir_all(&f1).unwrap();
        fs::write(f1.join("spec.md"), "# Digest Engine\n").unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        fs::create_dir_all(&f2).unwrap();
        fs::write(f2.join("spec.md"), "# Feature Two\n").unwrap();

        let first = scan_workspace(&ws).unwrap();
        let first_ids: Vec<_> = first.features.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(first_ids, vec!["002-feature", "001-digest-engine"]);
        let f2_mtime_before = fs::metadata(&f2).unwrap().modified().unwrap();

        // Update older feature so 001-digest-engine becomes newest.
        std::thread::sleep(std::time::Duration::from_millis(50));
        let tmp_note = f1.join("plan.md");
        fs::write(&tmp_note, "# Plan\n").unwrap();

        let second = scan_workspace(&ws).unwrap();
        let second_ids: Vec<_> = second.features.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(second_ids, vec!["001-digest-engine", "002-feature"]);
        let f2_mtime_after = fs::metadata(&f2).unwrap().modified().unwrap();
        assert_eq!(f2_mtime_before, f2_mtime_after);

        // Rescan again to verify order does not flip.
        let third = scan_workspace(&ws).unwrap();
        let third_ids: Vec<_> = third.features.iter().map(|f| f.id.as_str()).collect();
        assert_eq!(third_ids, vec!["001-digest-engine", "002-feature"]);

        let _ = fs::remove_dir_all(ws.parent().unwrap());
    }
}
