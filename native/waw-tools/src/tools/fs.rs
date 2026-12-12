use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use super::result::{arg_string, ToolResult};

/// Resolve `target` inside `root`, rejecting any escape.
///
/// This is a lexical mirror of `tui/src/agent/tools/resolve-path.ts`: `resolve`
/// normalises `.`/`..`, absolute paths inside the root are allowed, and a
/// Windows drive/UNC spelling is rejected on a non-Windows host instead of
/// being silently joined into the root. It is deliberately NOT a realpath
/// check — the TS tool follow symlinks, and changing that would change the
/// tool's meaning.
pub fn resolve_against_root(root: &Path, target: &str) -> Result<PathBuf, String> {
    #[cfg(not(windows))]
    if looks_like_windows_absolute(target) {
        return Err(format!("path escapes workspace root: {target}"));
    }

    let base = if root.is_absolute() {
        normalize(root)
    } else {
        normalize(
            &std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(root),
        )
    };

    let raw = Path::new(target);
    let joined = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        base.join(raw)
    };
    let abs = normalize(&joined);

    if !within(&base, &abs) {
        return Err(format!("path escapes workspace root: {}", abs.display()));
    }
    Ok(abs)
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                // `pop` on the root is a no-op; that is the same lexical result
                // as path.resolve('/..') => '/'.
                out.pop();
            }
            Component::RootDir | Component::Prefix(_) => out.push(component.as_os_str()),
            Component::Normal(part) => out.push(part),
        }
    }
    if out.as_os_str().is_empty() {
        out.push(".");
    }
    out
}

fn within(root: &Path, target: &Path) -> bool {
    #[cfg(windows)]
    {
        // Windows paths compare case-insensitively. Do it component-wise so a
        // sibling whose name merely starts with the root's name cannot pass.
        let mut root_parts = root.components();
        let mut target_parts = target.components();
        loop {
            match (root_parts.next(), target_parts.next()) {
                (None, _) => return true,
                (Some(_), None) => return false,
                (Some(a), Some(b)) => {
                    let a = a.as_os_str().to_string_lossy().to_lowercase();
                    let b = b.as_os_str().to_string_lossy().to_lowercase();
                    if a != b {
                        return false;
                    }
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        target == root || target.starts_with(root)
    }
}

fn looks_like_windows_absolute(target: &str) -> bool {
    let bytes = target.as_bytes();
    let drive = bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/');
    let unc = bytes.len() >= 3
        && (bytes[0] == b'\\' || bytes[0] == b'/')
        && (bytes[1] == b'\\' || bytes[1] == b'/')
        && bytes[2] != b'\\'
        && bytes[2] != b'/';
    drive || unc
}

fn iso_time(time: SystemTime) -> String {
    let dt: chrono::DateTime<Utc> = time.into();
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(crate) fn io_error(op: &str, path: &Path, err: &io::Error) -> String {
    let (code, message) = match err.kind() {
        io::ErrorKind::NotFound => ("ENOENT", "no such file or directory".to_string()),
        io::ErrorKind::PermissionDenied => ("EACCES", "permission denied".to_string()),
        io::ErrorKind::AlreadyExists => ("EEXIST", "file already exists".to_string()),
        io::ErrorKind::InvalidInput => ("EINVAL", "invalid argument".to_string()),
        _ => ("EIO", err.to_string()),
    };
    format!("{code}: {message}, {op} '{}'", path.display())
}

fn mode_string(metadata: &fs::Metadata) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        return format!("{:o}", metadata.permissions().mode());
    }
    #[cfg(not(unix))]
    {
        let _ = metadata;
        // Node on Windows reports the type bits plus 0666/0777. This is the
        // file/directory spelling; it is here so the JSON shape is stable.
        "100644".to_string()
    }
}

pub fn read_file(args: &Value, workspace_root: &Path) -> ToolResult {
    let target = arg_string(args, "path");
    if target.is_empty() {
        return ToolResult::json_error(&json!({ "error": "path is required" }));
    }
    let resolved = match resolve_against_root(workspace_root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    match fs::read(&resolved) {
        Ok(bytes) => {
            let content = String::from_utf8_lossy(&bytes).into_owned();
            ToolResult::json(&json!({ "path": resolved.to_string_lossy(), "content": content }))
        }
        Err(err) => ToolResult::json_error(
            &json!({ "error": io_error("open", &resolved, &err), "path": resolved.to_string_lossy() }),
        ),
    }
}

pub fn write_file(args: &Value, workspace_root: &Path) -> ToolResult {
    let target = arg_string(args, "path");
    let content = arg_string(args, "content");
    if target.is_empty() {
        return ToolResult::json_error(&json!({ "error": "path is required" }));
    }
    let resolved = match resolve_against_root(workspace_root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    let mkdir = args
        .get("mkdir")
        .map(|v| v != &Value::Bool(false))
        .unwrap_or(true);
    if mkdir {
        if let Some(parent) = resolved.parent() {
            if let Err(err) = fs::create_dir_all(parent) {
                return ToolResult::json_error(
                    &json!({ "error": io_error("mkdir", parent, &err), "path": resolved.to_string_lossy() }),
                );
            }
        }
    }
    match fs::write(&resolved, content.as_bytes()) {
        Ok(()) => {
            ToolResult::json(&json!({ "path": resolved.to_string_lossy(), "bytes": content.len() }))
        }
        Err(err) => ToolResult::json_error(
            &json!({ "error": io_error("open", &resolved, &err), "path": resolved.to_string_lossy() }),
        ),
    }
}

pub fn stat_path(args: &Value, workspace_root: &Path) -> ToolResult {
    let target = arg_string(args, "path");
    if target.is_empty() {
        return ToolResult::json_error(&json!({ "error": "path is required" }));
    }
    let resolved = match resolve_against_root(workspace_root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    match fs::metadata(&resolved) {
        Ok(metadata) => ToolResult::json(&json!({
            "path": resolved.to_string_lossy(),
            "size": metadata.len(),
            "isDir": metadata.is_dir(),
            "mode": mode_string(&metadata),
            "modTime": metadata.modified().map(iso_time).unwrap_or_default(),
        })),
        Err(err) => ToolResult::json_error(
            &json!({ "error": io_error("stat", &resolved, &err), "path": resolved.to_string_lossy() }),
        ),
    }
}

pub fn list_dir(args: &Value, workspace_root: &Path) -> ToolResult {
    // TS only accepts a string here (`typeof args.path === 'string' && args.path`);
    // a numeric path means ".". Using arg_string would turn 3 into "3".
    let raw = args
        .get("path")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or(".")
        .to_string();
    let target = raw;
    let resolved = match resolve_against_root(workspace_root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    let entries = match fs::read_dir(&resolved) {
        Ok(entries) => entries,
        Err(err) => {
            return ToolResult::json_error(
                &json!({ "error": io_error("scandir", &resolved, &err), "path": resolved.to_string_lossy() }),
            )
        }
    };
    let mut rows = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // Node's readdir INCLUDES dotfiles, but the TS tool filters every name
        // starting with `.`; preserve that (a model that wants .env has no
        // business seeing it through a directory listing).
        if name.starts_with('.') {
            continue;
        }
        match entry.metadata() {
            Ok(metadata) => rows.push(json!({
                "name": name,
                "isDir": metadata.is_dir(),
                "size": metadata.len(),
                "modTime": metadata.modified().map(iso_time).unwrap_or_default(),
            })),
            Err(_) => rows.push(json!({ "name": name, "isDir": false })),
        }
    }
    ToolResult::json(&json!({ "path": resolved.to_string_lossy(), "entries": rows }))
}

pub fn mkdir(args: &Value, workspace_root: &Path) -> ToolResult {
    let target = arg_string(args, "path");
    if target.is_empty() {
        return ToolResult::json_error(&json!({ "error": "path is required" }));
    }
    let resolved = match resolve_against_root(workspace_root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    match fs::create_dir_all(&resolved) {
        Ok(()) => ToolResult::json(&json!({ "path": resolved.to_string_lossy() })),
        Err(err) => ToolResult::json_error(
            &json!({ "error": io_error("mkdir", &resolved, &err), "path": resolved.to_string_lossy() }),
        ),
    }
}

pub fn remove(args: &Value, workspace_root: &Path) -> ToolResult {
    let target = arg_string(args, "path");
    // Strict boolean: a provider that sends the string "false" must not turn a
    // single-file delete into a recursive one.
    let recursive = args.get("recursive") == Some(&Value::Bool(true));
    if target.is_empty() {
        return ToolResult::json_error(&json!({ "error": "path is required" }));
    }
    let root = if workspace_root.is_absolute() {
        normalize(workspace_root)
    } else {
        normalize(
            &std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(workspace_root),
        )
    };
    let resolved = match resolve_against_root(&root, &target) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    if paths_equal(&root, &resolved) {
        return ToolResult::json_error(&json!({ "error": "cannot remove workspace root" }));
    }
    let metadata = match fs::symlink_metadata(&resolved) {
        Ok(metadata) => metadata,
        Err(err) => {
            return ToolResult::json_error(
                &json!({ "error": io_error("lstat", &resolved, &err), "path": resolved.to_string_lossy() }),
            )
        }
    };
    if metadata.is_dir() && !recursive {
        // Node's `rm(path, { recursive: false })` refuses EVERY directory,
        // including an empty one, with this exact ERR_FS_EISDIR message. Rust's
        // remove_dir would happily delete an empty directory — a semantic
        // change the model could observe.
        return ToolResult::json_error(&json!({
            "error": format!(
                "Path is a directory: rm returned EISDIR (is a directory) {}",
                resolved.display()
            ),
            "path": resolved.to_string_lossy(),
        }));
    }
    let result = if metadata.is_dir() {
        fs::remove_dir_all(&resolved)
    } else {
        fs::remove_file(&resolved)
    };
    match result {
        Ok(()) => ToolResult::json(&json!({ "path": resolved.to_string_lossy() })),
        Err(err) => ToolResult::json_error(
            &json!({ "error": io_error("rm", &resolved, &err), "path": resolved.to_string_lossy() }),
        ),
    }
}

pub fn move_path(args: &Value, workspace_root: &Path) -> ToolResult {
    let from = arg_string(args, "from");
    let to = arg_string(args, "to");
    if from.is_empty() || to.is_empty() {
        return ToolResult::json_error(&json!({ "error": "from and to are required" }));
    }
    let src = match resolve_against_root(workspace_root, &from) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    let dst = match resolve_against_root(workspace_root, &to) {
        Ok(path) => path,
        Err(reason) => return ToolResult::json_error(&json!({ "error": reason })),
    };
    if let Some(parent) = dst.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            return ToolResult::json_error(&json!({
                "error": io_error("mkdir", parent, &err),
                "from": src.to_string_lossy(),
                "to": dst.to_string_lossy(),
            }));
        }
    }
    match fs::rename(&src, &dst) {
        Ok(()) => ToolResult::json(&json!({
            "from": src.to_string_lossy(),
            "to": dst.to_string_lossy(),
        })),
        Err(err) => ToolResult::json_error(&json!({
            // Node includes the destination in a rename failure:
            // `ENOENT: ..., rename '/src' -> '/dst'`.
            "error": format!(
                "{} -> '{}'",
                io_error("rename", &src, &err),
                dst.to_string_lossy()
            ),
            "from": src.to_string_lossy(),
            "to": dst.to_string_lossy(),
        })),
    }
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.components()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .eq(b
                .components()
                .map(|c| c.as_os_str().to_string_lossy().to_lowercase()))
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("waw-tools-{tag}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn rejects_relative_escape_and_absolute_outside() {
        let root = temp_root("fence");
        assert!(resolve_against_root(&root, "../escape").is_err());
        assert!(resolve_against_root(&root, "/etc/passwd").is_err());
        assert!(resolve_against_root(&root, "a/../../b").is_err());
        assert!(resolve_against_root(&root, "a/../b").is_ok());
        fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(not(windows))]
    #[test]
    fn rejects_windows_spelling_on_unix() {
        let root = temp_root("winpath");
        assert!(resolve_against_root(&root, "C:\\Windows\\win.ini").is_err());
        assert!(resolve_against_root(&root, "\\\\server\\share").is_err());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn write_read_stat_list_move_remove() {
        let root = temp_root("roundtrip");
        let written = write_file(
            &serde_json::json!({ "path": "nested/a.txt", "content": "hello" }),
            &root,
        );
        assert!(written.is_error != Some(true));

        let read = read_file(&serde_json::json!({ "path": "nested/a.txt" }), &root);
        let body = serde_json::to_value(&read).unwrap();
        let text = body["content"][0]["text"].as_str().unwrap();
        assert!(text.contains("\"content\": \"hello\""));

        let listed = list_dir(&serde_json::json!({ "path": "nested" }), &root);
        let body = serde_json::to_value(&listed).unwrap();
        assert!(body["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("a.txt"));

        let moved = move_path(
            &serde_json::json!({ "from": "nested/a.txt", "to": "b.txt" }),
            &root,
        );
        assert!(moved.is_error != Some(true));
        assert!(root.join("b.txt").exists());

        let removed = remove(&serde_json::json!({ "path": "b.txt" }), &root);
        assert!(removed.is_error != Some(true));
        assert!(!root.join("b.txt").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn refuses_to_remove_the_workspace_root() {
        let root = temp_root("rmroot");
        let result = remove(
            &serde_json::json!({ "path": ".", "recursive": true }),
            &root,
        );
        assert!(result.is_error == Some(true));
        assert!(root.exists());
        fs::remove_dir_all(&root).unwrap();
    }
}
