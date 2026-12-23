use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use super::path_fence::{
    canonicalize_best_effort, paths_equal_canonical, reject_symlink_target,
    validate_target_segments, within_root,
};
use super::result::{arg_string, ToolResult};

/// Resolve `target` inside `root`, rejecting any escape.
///
/// Mirrors `tui/src/agent/tools/resolve-path.ts`: `resolve` normalises
/// `.`/`..`, absolute paths inside the root are allowed, Win32 alias segments
/// (`.. `, `foo.`, reserved devices, ADS colons) and drive-relative forms are
/// rejected, and both root and target (or their nearest existing ancestor) are
/// canonicalized so a symlink/junction cannot escape the workspace root.
pub fn resolve_against_root(root: &Path, target: &str) -> Result<PathBuf, String> {
    #[cfg(not(windows))]
    if looks_like_windows_absolute(target) {
        return Err(format!("path escapes workspace root: {target}"));
    }
    if validate_target_segments(target).is_err() {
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
    } else if cfg!(windows) && raw.has_root() {
        // Node's `path.isAbsolute('/etc/passwd')` is true on Windows and
        // `path.resolve('/etc/passwd')` anchors it to process.cwd()'s drive.
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(raw)
    } else {
        base.join(raw)
    };
    let abs = normalize(&joined);

    if !within_root(&base, &abs) {
        return Err(format!("path escapes workspace root: {}", abs.display()));
    }
    let canonical_base = canonicalize_best_effort(&base)
        .map_err(|_| format!("path escapes workspace root: {}", abs.display()))?;
    let canonical_abs = canonicalize_best_effort(&abs)
        .map_err(|_| format!("path escapes workspace root: {}", abs.display()))?;
    if !within_root(&canonical_base, &canonical_abs) {
        return Err(format!("path escapes workspace root: {}", abs.display()));
    }
    Ok(abs)
}

#[cfg(not(windows))]
fn looks_like_windows_absolute(target: &str) -> bool {
    let bytes = target.as_bytes();
    (bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'/' || bytes[2] == b'\\'))
        || target.starts_with("\\\\")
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
        // Match libuv/Node `fs.statSync` on Windows: 040666 for directories,
        // 0100444 for read-only files, 0100666 for writable regular files.
        if metadata.is_dir() {
            "40666".to_string()
        } else if metadata.permissions().readonly() {
            "100444".to_string()
        } else {
            "100666".to_string()
        }
    }
}

const DEFAULT_READ_RANGE_LINES: usize = 200;
const MAX_READ_FILE_BYTES: usize = 120_000;

fn parse_positive_int(args: &Value, key: &str) -> Option<usize> {
    let n = args.get(key)?.as_f64()?;
    if !n.is_finite() || n < 1.0 {
        return None;
    }
    Some(n.floor() as usize)
}

fn truncate_utf8(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

fn slice_read_file_payload(path: &Path, content: &str, args: &Value, max_bytes: usize) -> Value {
    let path_str = path.to_string_lossy();
    let start_line = parse_positive_int(args, "startLine");
    let end_line = parse_positive_int(args, "endLine");
    let has_range = start_line.is_some() || end_line.is_some();
    let want_line_numbers = match args.get("lineNumbers").and_then(Value::as_bool) {
        Some(flag) => flag,
        None => has_range,
    };

    if !has_range && !want_line_numbers && content.len() <= max_bytes {
        return json!({ "path": path_str, "content": content });
    }

    let lines: Vec<&str> = content.lines().collect();
    let total_lines = lines.len();
    if total_lines == 0 {
        return json!({
            "path": path_str,
            "content": "",
            "totalLines": 0,
            "startLine": 0,
            "endLine": 0,
        });
    }

    let req_start = start_line.unwrap_or(1);
    let req_end = match end_line {
        Some(end) => end.max(req_start),
        None => match start_line {
            Some(_) => req_start.saturating_add(DEFAULT_READ_RANGE_LINES - 1),
            None => total_lines,
        },
    };

    if req_start > total_lines {
        return json!({
            "path": path_str,
            "content": "",
            "totalLines": total_lines,
            "startLine": req_start,
            "endLine": total_lines,
        });
    }

    let clamped_end = total_lines.min(req_end);
    let mut out: Vec<String> = Vec::new();
    let mut used_bytes: usize = 0;
    let mut actual_end = req_start - 1;
    let mut truncated = false;

    for line_no in req_start..=clamped_end {
        let raw_line = lines[line_no - 1];
        let formatted = if want_line_numbers {
            format!("{line_no}: {raw_line}")
        } else {
            raw_line.to_string()
        };
        let sep_bytes = usize::from(!out.is_empty());
        if used_bytes + sep_bytes + formatted.len() > max_bytes {
            if out.is_empty() {
                out.push(truncate_utf8(&formatted, max_bytes).to_string());
                actual_end = line_no;
            }
            truncated = true;
            break;
        }
        used_bytes += sep_bytes + formatted.len();
        out.push(formatted);
        actual_end = line_no;
    }

    let mut payload = serde_json::Map::new();
    payload.insert("path".to_string(), json!(path_str));
    payload.insert("content".to_string(), json!(out.join("\n")));
    payload.insert("totalLines".to_string(), json!(total_lines));
    payload.insert("startLine".to_string(), json!(req_start));
    payload.insert("endLine".to_string(), json!(actual_end));
    if truncated {
        payload.insert("truncated".to_string(), json!(true));
    }
    Value::Object(payload)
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
            let content = String::from_utf8_lossy(&bytes);
            let payload = slice_read_file_payload(&resolved, &content, args, MAX_READ_FILE_BYTES);
            ToolResult::json(&payload)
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
    if let Err(reason) = reject_symlink_target(&resolved) {
        return ToolResult::json_error(
            &json!({ "error": reason, "path": resolved.to_string_lossy() }),
        );
    }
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
    let include_hidden = args.get("includeHidden") == Some(&Value::Bool(true));
    let mut rows = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // Node's readdir INCLUDES dotfiles; filter them unless the caller
        // explicitly asks for hidden entries with `includeHidden: true`.
        if name == "." || name == ".." || (!include_hidden && name.starts_with('.')) {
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
    let is_root = paths_equal(&root, &resolved)
        || match (
            canonicalize_best_effort(&root),
            canonicalize_best_effort(&resolved),
        ) {
            (Ok(canon_root), Ok(canon_resolved)) => paths_equal(&canon_root, &canon_resolved),
            _ => false,
        };
    if is_root {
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
    if let Err(reason) = reject_symlink_target(&dst) {
        return ToolResult::json_error(&json!({
            "error": reason,
            "from": src.to_string_lossy(),
            "to": dst.to_string_lossy(),
        }));
    }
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
    paths_equal_canonical(a, b)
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

    #[test]
    fn rejects_win32_alias_segments() {
        let root = temp_root("alias");
        for bad in [
            "sub/.. /.. /Windows/win.ini",
            ".. /escape",
            ". /file",
            "foo./bar",
            "foo /bar",
            "NUL",
            "nested/CON.txt",
            "COM1.log",
            "CONIN$",
            "nested/CONOUT$.txt",
            "CLOCK$",
            "COM0",
            "LPT0.log",
            "COM\u{00B9}",
            "LPT\u{00B2}.txt",
            "a:b",
            "C:relative",
            "file\0name",
        ] {
            assert!(
                resolve_against_root(&root, bad).is_err(),
                "expected alias path to be rejected: {bad:?}"
            );
        }
        assert!(resolve_against_root(&root, "normal.name").is_ok());
        assert!(resolve_against_root(&root, "dir/file.txt").is_ok());
        fs::remove_dir_all(&root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_escape_on_read_write_and_final_symlink() {
        use std::os::unix::fs::symlink;

        let root = temp_root("symlink-root");
        let outside = temp_root("symlink-outside");
        fs::write(outside.join("secret.txt"), "secret").unwrap();

        // Directory symlink pointing outside the root.
        symlink(&outside, root.join("out")).unwrap();
        assert!(resolve_against_root(&root, "out/secret.txt").is_err());
        assert!(resolve_against_root(&root, "out/new.txt").is_err());
        let written = write_file(
            &serde_json::json!({ "path": "out/new.txt", "content": "x" }),
            &root,
        );
        assert!(written.is_error == Some(true));
        assert!(!outside.join("new.txt").exists());

        // File symlink pointing outside.
        symlink(outside.join("secret.txt"), root.join("leak.txt")).unwrap();
        assert!(resolve_against_root(&root, "leak.txt").is_err());

        // Symlink pointing inside the root resolves safely, but writing through
        // an existing final symlink is still refused.
        fs::write(root.join("inside.txt"), "before").unwrap();
        symlink(root.join("inside.txt"), root.join("alias.txt")).unwrap();
        assert!(resolve_against_root(&root, "alias.txt").is_ok());
        let write_alias = write_file(
            &serde_json::json!({ "path": "alias.txt", "content": "after" }),
            &root,
        );
        assert!(write_alias.is_error == Some(true));
        assert_eq!(
            fs::read_to_string(root.join("inside.txt")).unwrap(),
            "before"
        );

        fs::remove_dir_all(&root).unwrap();
        fs::remove_dir_all(&outside).unwrap();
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

        // Passing the canonicalized path (e.g. verbatim `\\?\...` on Windows)
        // must also be rejected as the workspace root.
        let canon = fs::canonicalize(&root).unwrap();
        let result_canon = remove(
            &serde_json::json!({ "path": canon.to_string_lossy(), "recursive": true }),
            &root,
        );
        assert!(result_canon.is_error == Some(true));
        assert!(root.exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn read_file_supports_line_ranges_line_numbers_and_truncation() {
        let root = temp_root("slice");
        fs::write(root.join("sample.txt"), "one\ntwo\nthree\nfour\nfive\n").unwrap();

        let ranged = read_file(
            &serde_json::json!({ "path": "sample.txt", "startLine": 2, "endLine": 4 }),
            &root,
        );
        let body = serde_json::to_value(&ranged).unwrap();
        let parsed: Value =
            serde_json::from_str(body["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(parsed["content"], "2: two\n3: three\n4: four");
        assert_eq!(parsed["totalLines"], 5);
        assert_eq!(parsed["startLine"], 2);
        assert_eq!(parsed["endLine"], 4);

        let plain = read_file(
            &serde_json::json!({ "path": "sample.txt", "startLine": 2, "endLine": 3, "lineNumbers": false }),
            &root,
        );
        let body = serde_json::to_value(&plain).unwrap();
        let parsed: Value =
            serde_json::from_str(body["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(parsed["content"], "two\nthree");

        let capped = slice_read_file_payload(
            &root.join("sample.txt"),
            "alpha\nbeta\ngamma\n",
            &serde_json::json!({}),
            10,
        );
        assert_eq!(capped["truncated"], true);
        assert_eq!(capped["endLine"], 2);
        assert_eq!(capped["content"], "alpha\nbeta");

        let capped_one = slice_read_file_payload(
            &root.join("sample.txt"),
            "alpha\nbeta\ngamma\n",
            &serde_json::json!({}),
            9,
        );
        assert_eq!(capped_one["truncated"], true);
        assert_eq!(capped_one["endLine"], 1);
        assert_eq!(capped_one["content"], "alpha");

        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn list_dir_respects_include_hidden() {
        let root = temp_root("hidden");
        fs::write(root.join(".secret"), "x").unwrap();
        fs::write(root.join("visible.txt"), "y").unwrap();

        let hidden_off = list_dir(&serde_json::json!({ "path": "." }), &root);
        let text_off = serde_json::to_value(&hidden_off).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text_off.contains("visible.txt"));
        assert!(!text_off.contains(".secret"));

        let hidden_on = list_dir(
            &serde_json::json!({ "path": ".", "includeHidden": true }),
            &root,
        );
        let text_on = serde_json::to_value(&hidden_on).unwrap()["content"][0]["text"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(text_on.contains("visible.txt"));
        assert!(text_on.contains(".secret"));

        fs::remove_dir_all(&root).unwrap();
    }
}
