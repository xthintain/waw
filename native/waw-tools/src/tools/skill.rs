//! `skill::read` — the model's fenced door into an installed skill book.
//!
//! The control plane still decides WHICH book the id means (the plugin hub owns
//! the server list and its enabled state). This module does the part that is
//! pure filesystem work: path validation, realpath containment, the
//! `.edited/SKILL.md` override, the 256 KiB ceiling and UTF-16 maxChars.
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

use super::path_fence::{paths_equal_canonical, validate_target_segments, within_root};
use super::result::{arg_string, ToolResult};

const MAX_BYTES: u64 = 256 * 1024;
const DEFAULT_CHARS: usize = 32_000;
const MAX_CHARS: usize = 64_000;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillHost {
    skills_dir: String,
    #[serde(default)]
    skill: Option<SkillMeta>,
    /// Enabled file-backed skill ids, already filtered by the host. Only used
    /// to make an unknown-id error actionable.
    #[serde(default)]
    available: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SkillMeta {
    name: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    enabled: Option<bool>,
}

/// Read a skill book's main `SKILL.md` (honoring `.edited/SKILL.md`, realpath
/// containment, the 256 KiB cap and the 32k UTF-16 default clamp). Used by
/// `spec::*` capability tools to attach their method book identically to TS
/// `readSkillFile({ skillsDir, id }).content`.
pub fn read_main_book(skills_dir: &Path, id: &str) -> Option<String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return None;
    }
    let skills_root = fs::canonicalize(skills_dir).ok()?;
    let book = fs::canonicalize(skills_root.join(trimmed)).ok()?;
    if !within_root(&skills_root, &book) || paths_equal_canonical(&skills_root, &book) {
        return None;
    }
    let source = match try_read_book_file(&book, &[".edited", "SKILL.md"]) {
        Ok(Some(source)) => source,
        Ok(None) => read_book_file(&book, &["SKILL.md".to_string()]).ok()?,
        Err(_) => return None,
    };
    if source.text.encode_utf16().count() > DEFAULT_CHARS {
        Some(truncate_utf16(&source.text, DEFAULT_CHARS))
    } else {
        Some(source.text)
    }
}

pub fn read(args: &Value, host: Option<&Value>) -> ToolResult {
    let id = arg_string(args, "id").trim().to_string();
    if id.is_empty() {
        return ToolResult::error("id is required");
    }
    let parsed: SkillHost = match host.and_then(|value| serde_json::from_value(value.clone()).ok()) {
        Some(host) => host,
        None => return ToolResult::error(unknown_skill_message(&id, &[])),
    };
    let Some(skill) = parsed.skill else {
        return ToolResult::error(unknown_skill_message(&id, &parsed.available));
    };
    if skill.enabled == Some(false) {
        return ToolResult::error(format!(
            "skill \"{id}\" is disabled — enable it in /plugins first"
        ));
    }
    // `files` is what the model is told exists (empty stays empty, exactly as
    // the TS handler renders `server.skill?.files ?? []`). `available` is the
    // fallback used only in the actionable error suffix.
    let files = skill.files.clone();
    let available = if files.is_empty() {
        vec!["SKILL.md".to_string()]
    } else {
        files.clone()
    };
    if id == "." || id == ".." || id.contains('/') || id.contains('\\') || id.contains('\0') {
        return with_files(format!("非法的 skill id：{id}"), &available);
    }

    let file_arg = args
        .get("file")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("SKILL.md");
    let segments = match split_relative_path(file_arg) {
        Ok(segments) => segments,
        Err(message) => return with_files(message, &available),
    };
    let max_chars = args
        .get("maxChars")
        .and_then(Value::as_f64)
        .map(clamp_chars)
        .unwrap_or(DEFAULT_CHARS);

    let skills_root = match fs::canonicalize(Path::new(&parsed.skills_dir)) {
        Ok(path) => path,
        Err(err) => {
            return with_files(
                node_realpath_error(Path::new(&parsed.skills_dir), &err),
                &available,
            )
        }
    };
    let book = match fs::canonicalize(skills_root.join(&id)) {
        Ok(path) => path,
        Err(err) => {
            return with_files(node_realpath_error(&skills_root.join(&id), &err), &available)
        }
    };
    if !within_root(&skills_root, &book) || paths_equal_canonical(&skills_root, &book) {
        return with_files(format!("拒绝读取 skill 目录之外的路径：{id}"), &available);
    }

    let requested_main = segments.len() == 1 && segments[0] == "SKILL.md";
    let source = if requested_main {
        match try_read_book_file(&book, &[".edited", "SKILL.md"]) {
            Ok(Some(source)) => source,
            Ok(None) => match read_book_file(&book, &segments) {
                Ok(source) => source,
                Err(message) => return with_files(message, &available),
            },
            Err(message) => return with_files(message, &available),
        }
    } else {
        match read_book_file(&book, &segments) {
            Ok(source) => source,
            Err(message) => return with_files(message, &available),
        }
    };

    let utf16_len = source.text.encode_utf16().count();
    let truncated = utf16_len > max_chars;
    let content = if truncated {
        truncate_utf16(&source.text, max_chars)
    } else {
        source.text
    };
    ToolResult::json(&json!({
        "id": id,
        "name": skill.name,
        "file": segments.join("/"),
        "content": content,
        "truncated": truncated,
        "files": files,
    }))
}

fn unknown_skill_message(id: &str, available: &[String]) -> String {
    let base = format!(
        "unknown skill: {id} — see installed skills in /plugins (or plugin::list in the desktop surface)"
    );
    if available.is_empty() {
        return base;
    }
    format!("{base}（可用 skill id：{}）", available.join(", "))
}

struct Source {
    text: String,
}

fn with_files(message: String, files: &[String]) -> ToolResult {
    let available = if files.is_empty() {
        "SKILL.md".to_string()
    } else {
        files.join(", ")
    };
    ToolResult::error(format!("{message}（可用文件：{available}）"))
}

fn clamp_chars(value: f64) -> usize {
    if !value.is_finite() || value <= 0.0 {
        return DEFAULT_CHARS;
    }
    let n = value.trunc();
    if n > MAX_CHARS as f64 {
        MAX_CHARS
    } else {
        n as usize
    }
}

fn truncate_utf16(text: &str, max: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in text.chars() {
        let width = ch.len_utf16();
        if used + width > max {
            break;
        }
        out.push(ch);
        used += width;
    }
    out
}

fn split_relative_path(file: &str) -> Result<Vec<String>, String> {
    if file.is_empty() || file.contains('\0') || file.contains('\\') {
        return Err(format!("非法的 skill 文件路径：{file}"));
    }
    if file.starts_with('/') || looks_like_drive(file) {
        return Err(format!("skill 文件路径必须是相对路径：{file}"));
    }
    let segments: Vec<String> = file.split('/').map(str::to_string).collect();
    if segments
        .iter()
        .any(|s| s.is_empty() || s == "." || s == "..")
        || validate_target_segments(file).is_err()
    {
        return Err(format!("非法的 skill 文件路径：{file}"));
    }
    Ok(segments)
}

fn looks_like_drive(file: &str) -> bool {
    let bytes = file.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn try_read_book_file(book: &Path, segments: &[&str]) -> Result<Option<Source>, String> {
    let joined = segments
        .iter()
        .fold(book.to_path_buf(), |path, part| path.join(part));
    if !joined.exists() {
        return Ok(None);
    }
    read_book_file_owned(book, &joined, &segments.join("/")).map(Some)
}

fn read_book_file(book: &Path, segments: &[String]) -> Result<Source, String> {
    let joined = segments
        .iter()
        .fold(book.to_path_buf(), |path, part| path.join(part));
    let display = segments.join("/");
    read_book_file_owned(book, &joined, &display)
}

fn read_book_file_owned(book: &Path, joined: &Path, display: &str) -> Result<Source, String> {
    let target = match fs::canonicalize(joined) {
        Ok(path) => path,
        Err(err) => return Err(node_realpath_error(joined, &err)),
    };
    if !within_root(book, &target) || paths_equal_canonical(book, &target) {
        return Err(format!("拒绝读取 skill 目录之外的路径：{display}"));
    }
    let metadata = match fs::metadata(&target) {
        Ok(metadata) => metadata,
        Err(err) => return Err(node_stat_error(&target, &err)),
    };
    if !metadata.is_file() {
        return Err(format!("不是文件：{display}"));
    }
    if metadata.len() > MAX_BYTES {
        let kib = (metadata.len() as f64 / 1024.0).ceil() as u64;
        return Err(format!(
            "skill 文件过大：{display}（{kib} KiB > {} KiB）",
            MAX_BYTES / 1024
        ));
    }
    let bytes = fs::read(&target).map_err(|err| node_read_error(&target, &err))?;
    Ok(Source {
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

fn display_path(path: &Path) -> String {
    let raw = path.display().to_string();
    #[cfg(windows)]
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    raw
}

fn node_realpath_error(path: &Path, err: &std::io::Error) -> String {
    let message = match err.kind() {
        std::io::ErrorKind::NotFound => "no such file or directory",
        std::io::ErrorKind::PermissionDenied => "permission denied",
        _ => return err.to_string(),
    };
    format!("ENOENT: {message}, lstat '{}'", display_path(path))
}

fn node_stat_error(path: &Path, err: &std::io::Error) -> String {
    let message = match err.kind() {
        std::io::ErrorKind::NotFound => "no such file or directory",
        std::io::ErrorKind::PermissionDenied => "permission denied",
        _ => return err.to_string(),
    };
    format!("ENOENT: {message}, stat '{}'", display_path(path))
}

fn node_read_error(path: &Path, err: &std::io::Error) -> String {
    let message = match err.kind() {
        std::io::ErrorKind::NotFound => "no such file or directory",
        std::io::ErrorKind::PermissionDenied => "permission denied",
        _ => return err.to_string(),
    };
    format!("ENOENT: {message}, open '{}'", display_path(path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn book() -> (PathBuf, Value) {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("waw-tools-skill-{}-{nanos}", std::process::id()));
        fs::create_dir_all(root.join("demo/references")).unwrap();
        fs::write(root.join("demo/SKILL.md"), "shipped").unwrap();
        fs::write(root.join("demo/references/forms.md"), "forms").unwrap();
        let host = json!({
            "skillsDir": root.to_string_lossy(),
            "skill": { "name": "Demo", "files": ["SKILL.md", "references/forms.md"], "enabled": true }
        });
        (root, host)
    }

    #[test]
    fn reads_main_and_nested_files() {
        let (root, host) = book();
        let main = read(&json!({"id": "demo"}), Some(&host));
        assert!(serde_json::to_value(&main).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("shipped"));
        let nested = read(
            &json!({"id": "demo", "file": "references/forms.md"}),
            Some(&host),
        );
        assert!(serde_json::to_value(&nested).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("forms"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn edited_override_wins_only_for_main() {
        let (root, host) = book();
        fs::create_dir_all(root.join("demo/.edited")).unwrap();
        fs::write(root.join("demo/.edited/SKILL.md"), "edited").unwrap();
        let main = read(&json!({"id": "demo"}), Some(&host));
        assert!(serde_json::to_value(&main).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("edited"));
        let nested = read(
            &json!({"id": "demo", "file": "references/forms.md"}),
            Some(&host),
        );
        assert!(serde_json::to_value(&nested).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("forms"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_escapes_and_disabled_books() {
        let (root, host) = book();
        let escape = read(&json!({"id": "demo", "file": "../outside"}), Some(&host));
        assert!(escape.is_error == Some(true));
        for bad in [
            "CON.md",
            "CONIN$",
            "COM0",
            "foo.",
            "references/foo /a.md",
            "foo:bar",
        ] {
            let res = read(&json!({"id": "demo", "file": bad}), Some(&host));
            assert!(
                res.is_error == Some(true),
                "expected bad skill file to be rejected: {bad:?}"
            );
            let text = serde_json::to_value(res).unwrap()["content"][0]["text"]
                .as_str()
                .unwrap()
                .to_string();
            assert!(
                text.contains("非法的 skill 文件路径"),
                "unexpected error for {bad:?}: {text}"
            );
        }
        let id_escape = read(&json!({"id": "../outside"}), Some(&host));
        let id_text = serde_json::to_value(id_escape).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(id_text.contains("非法的 skill id"));
        let disabled = json!({
            "skillsDir": root.to_string_lossy(),
            "skill": { "name": "Demo", "files": [], "enabled": false }
        });
        let result = read(&json!({"id": "demo"}), Some(&disabled));
        let text = serde_json::to_value(result).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text.contains("disabled"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_linked_book_outside_skills_dir() {
        let (root, _host) = book();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let outside = std::env::temp_dir().join(format!(
            "waw-tools-skill-outside-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("SKILL.md"), "leaked").unwrap();

        let link = root.join("escape");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        #[cfg(windows)]
        {
            // Junctions work without administrator/developer-mode privileges.
            let status = std::process::Command::new("cmd")
                .args([
                    "/C",
                    "mklink",
                    "/J",
                    &link.to_string_lossy(),
                    &outside.to_string_lossy(),
                ])
                .output()
                .expect("spawn cmd mklink")
                .status;
            assert!(status.success(), "failed to create test junction");
        }

        assert!(read_main_book(&root, "escape").is_none());
        let host = json!({
            "skillsDir": root.to_string_lossy(),
            "skill": { "name": "Escape", "files": ["SKILL.md"], "enabled": true }
        });
        let res = read(&json!({"id": "escape"}), Some(&host));
        assert!(res.is_error == Some(true));
        let text = serde_json::to_value(res).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(
            text.contains("拒绝读取 skill 目录之外的路径"),
            "unexpected error: {text}"
        );

        let _ = fs::remove_dir(&link);
        fs::remove_dir_all(outside).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn clamp_and_utf16_truncation() {
        assert_eq!(clamp_chars(0.0), DEFAULT_CHARS);
        assert_eq!(clamp_chars(100_000.0), MAX_CHARS);
        assert_eq!(truncate_utf16("a😀b", 3), "a😀");
    }
}
