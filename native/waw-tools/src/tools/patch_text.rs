//! `cmd::apply_patch`'s local (non-git) half: the Codex patch parser/applier
//! and the argument sanitizer.
//!
//! This is a byte-for-byte port of `tui/src/agent/tools/apply-patch-text.ts`.
//! The patch parser is deliberately independent of git; a Codex `*** Begin
//! Patch` must work on a workspace that is not a repository.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::fs::resolve_against_root;
use super::path_fence::reject_symlink_target;
use super::text_encoding::{decode_text_file, encode_text_file};

fn any_line(text: &str, predicate: impl Fn(&str) -> bool) -> bool {
    text.split('\n').any(predicate)
}

fn is_codex_begin(line: &str) -> bool {
    let Some(rest) = line.strip_prefix("***") else {
        return false;
    };
    rest.trim_start().starts_with("Begin Patch")
}

fn is_codex_end(line: &str) -> bool {
    let Some(rest) = line.trim_end().strip_prefix("***") else {
        return false;
    };
    let rest = rest.trim_start();
    rest.strip_prefix("End Patch")
        .is_some_and(|tail| tail.trim().is_empty())
}

fn codex_op_header(line: &str) -> Option<(&'static str, String)> {
    let rest = line.strip_prefix("***")?;
    if !rest.chars().next().is_some_and(char::is_whitespace) {
        return None;
    }
    let rest = rest.trim_start();
    let (kind, tail) = if let Some(tail) = rest.strip_prefix("Add File:") {
        ("add", tail)
    } else if let Some(tail) = rest.strip_prefix("Update File:") {
        ("update", tail)
    } else if let Some(tail) = rest.strip_prefix("Delete File:") {
        ("delete", tail)
    } else {
        return None;
    };
    let path = tail.trim();
    if path.is_empty() {
        return None;
    }
    Some((kind, path.to_string()))
}

pub fn looks_like_codex_patch(text: &str) -> bool {
    any_line(text, |line| {
        is_codex_begin(line) || codex_op_header(line).is_some()
    })
}

pub fn looks_like_unified_diff(text: &str) -> bool {
    any_line(text, |line| {
        line.starts_with("diff --git ") || line.starts_with("--- ") || line.starts_with("+++ ")
    })
}

fn strip_fence(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    let Some(start) = lines.iter().position(|line| {
        let Some(rest) = line.strip_prefix("```") else {
            return false;
        };
        let tag = rest.trim();
        tag.is_empty() || tag == "diff" || tag == "patch"
    }) else {
        return text.to_string();
    };
    let Some(end) = lines
        .iter()
        .enumerate()
        .skip(start + 1)
        .find_map(|(index, line)| (line.trim() == "```").then_some(index))
    else {
        return text.to_string();
    };
    lines[start + 1..end].join("\n")
}

/// The model sometimes sends literal `\n` inside the JSON string. The TS
/// helper repairs only the obvious cases so real source literals survive.
pub fn unescape_patch_escapes(raw: &str) -> String {
    let mut text = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n");
    text = strip_fence(&text);
    text = text
        .split('\n')
        .filter(|line| {
            let trimmed = line.trim();
            trimmed != "--allow-empty" && trimmed != "--allow_empty"
        })
        .collect::<Vec<_>>()
        .join("\n");
    let has_real_newline = text.contains('\n');
    let glued_headers = ["\\n--- ", "\\n+++ ", "\\n@@ ", "\\n*** "]
        .iter()
        .any(|needle| text.contains(needle))
        || text
            .split('\n')
            .any(|line| line.starts_with("--- ") && line.contains("\\n+++ "));
    if text.contains("\\n")
        && (!has_real_newline
            || glued_headers
            || (!looks_like_unified_diff(&text) && !looks_like_codex_patch(&text)))
    {
        text = text
            .replace("\\n", "\n")
            .replace("\\t", "\t")
            .replace("\\r", "");
    }
    text.replace("\r\n", "\n")
}

/// `sanitizeApplyPatchArgs`: drop git-style flags and unescape `patch`/`diff`.
pub fn sanitize_apply_patch_args(args: &Value) -> Value {
    let Some(object) = args.as_object() else {
        return args.clone();
    };
    let mut record = object.clone();
    record.remove("allow-empty");
    record.remove("allow_empty");
    record.remove("allowEmpty");
    let original_patch = record
        .get("patch")
        .filter(|value| !value.is_null())
        .cloned()
        .or_else(|| record.get("diff").cloned());
    let Some(Value::String(original)) = original_patch else {
        return Value::Object(record);
    };
    let next = unescape_patch_escapes(&original);
    record.insert("patch".to_string(), Value::String(next));
    if record.get("diff").and_then(Value::as_str) == Some(original.as_str()) {
        record.remove("diff");
    }
    Value::Object(record)
}

fn assert_inside_root(root: &str, rel: &str) -> Result<PathBuf, String> {
    let mut cleaned = rel;
    if let Some(rest) = cleaned.strip_prefix("./") {
        cleaned = rest;
    } else if let Some(rest) = cleaned.strip_prefix(".\\") {
        cleaned = rest;
    }
    let bytes = cleaned.as_bytes();
    let drive_spelling = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if cleaned.is_empty()
        || cleaned.starts_with('/')
        || cleaned.starts_with('\\')
        || drive_spelling
        || Path::new(cleaned).is_absolute()
    {
        return Err(format!("patch path escapes workspace: {rel}"));
    }
    resolve_against_root(Path::new(root), cleaned)
        .map_err(|_| format!("patch path escapes workspace: {rel}"))
}

fn node_open_error(path: &Path, err: &io::Error) -> String {
    match err.kind() {
        io::ErrorKind::NotFound => {
            format!(
                "ENOENT: no such file or directory, open '{}'",
                path.display()
            )
        }
        io::ErrorKind::PermissionDenied => {
            format!("EACCES: permission denied, open '{}'", path.display())
        }
        _ => err.to_string(),
    }
}

fn read_text_for_patch(
    abs: &Path,
    label: &str,
) -> Result<super::text_encoding::DecodedTextFile, String> {
    let bytes = fs::read(abs).map_err(|err| format!("{label}: {}", node_open_error(abs, &err)))?;
    decode_text_file(&bytes).map_err(|err| format!("{label}: {err}"))
}

fn apply_hunk(content: &str, hunk_body: &[String]) -> Result<String, String> {
    let eol = if content.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let normalized = content.replace("\r\n", "\n");
    let mut old_lines = Vec::new();
    let mut new_lines = Vec::new();
    for raw_line in hunk_body {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some(rest) = line.strip_prefix('+') {
            new_lines.push(rest.to_string());
        } else if let Some(rest) = line.strip_prefix('-') {
            old_lines.push(rest.to_string());
        } else if line.starts_with('\\') {
            continue;
        } else {
            let context = line.strip_prefix(' ').unwrap_or(line);
            old_lines.push(context.to_string());
            new_lines.push(context.to_string());
        }
    }
    let old_block = old_lines.join("\n");
    let new_block = new_lines.join("\n");
    let restore_eol = |text: String| {
        if eol == "\n" {
            text
        } else {
            text.replace('\n', eol)
        }
    };
    if old_block.is_empty() {
        if normalized.is_empty() {
            return Ok(restore_eol(new_block));
        }
        let combined = if normalized.ends_with('\n') {
            format!("{normalized}{new_block}")
        } else {
            format!("{normalized}\n{new_block}")
        };
        return Ok(restore_eol(combined));
    }
    let Some(first) = normalized.find(&old_block) else {
        return Err("codex hunk context not found in file".to_string());
    };
    let next_start = first
        + normalized[first..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
    if normalized[next_start..].find(&old_block).is_some() {
        return Err("codex hunk context matched more than once".to_string());
    }
    let replaced = format!(
        "{}{}{}",
        &normalized[..first],
        new_block,
        &normalized[first + old_block.len()..]
    );
    Ok(restore_eol(replaced))
}

#[derive(Debug)]
pub struct CodexFileOp {
    pub kind: &'static str,
    pub path: String,
    pub lines: Vec<String>,
}

pub fn parse_codex_ops(text: &str) -> Vec<CodexFileOp> {
    let candidate = text.trim_end_matches(['\n', '\r']);
    let end_line_start = candidate.rfind('\n').map(|at| at + 1).unwrap_or(0);
    let with_end = is_codex_end(&candidate[end_line_start..]);
    let mut body = if with_end {
        candidate[..end_line_start].trim_end_matches(['\n', '\r'])
    } else {
        text
    };
    let first = body.split('\n').next().unwrap_or("");
    if is_codex_begin(first) {
        body = body.split_once('\n').map(|(_, rest)| rest).unwrap_or("");
    }
    let lines: Vec<&str> = body.split('\n').collect();
    let mut ops = Vec::new();
    let mut current: Option<CodexFileOp> = None;
    for raw_line in lines {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if let Some((kind, path)) = codex_op_header(line) {
            if let Some(op) = current.take() {
                ops.push(op);
            }
            current = Some(CodexFileOp {
                kind,
                path,
                lines: Vec::new(),
            });
            continue;
        }
        if let Some(op) = current.as_mut() {
            op.lines.push(line.to_string());
        }
    }
    if let Some(op) = current {
        ops.push(op);
    }
    ops
}

pub fn apply_codex_patch(root: &str, text: &str) -> Result<Vec<String>, String> {
    let ops = parse_codex_ops(text);
    if ops.is_empty() {
        return Err("no valid patches in input".to_string());
    }
    let mut done = Vec::new();
    for op in ops {
        let abs = assert_inside_root(root, &op.path)?;
        if op.kind == "delete" {
            match fs::remove_file(&abs) {
                Ok(()) => {}
                Err(err) if err.kind() == io::ErrorKind::NotFound => {}
                Err(err) => return Err(node_open_error(&abs, &err)),
            }
            done.push(format!("deleted {}", op.path));
            continue;
        }
        if op.kind == "add" {
            let content = op
                .lines
                .iter()
                .filter(|line| line.starts_with('+') || line.starts_with(' '))
                .map(|line| &line[1..])
                .collect::<Vec<_>>()
                .join("\n");
            let content = if content.ends_with('\n') {
                content
            } else {
                format!("{content}\n")
            };
            if let Some(parent) = abs.parent() {
                fs::create_dir_all(parent).map_err(|err| node_open_error(parent, &err))?;
            }
            reject_symlink_target(&abs)
                .map_err(|_| format!("patch path escapes workspace: {}", op.path))?;
            fs::write(&abs, content).map_err(|err| node_open_error(&abs, &err))?;
            done.push(format!("added {}", op.path));
            continue;
        }
        reject_symlink_target(&abs)
            .map_err(|_| format!("patch path escapes workspace: {}", op.path))?;
        let file = read_text_for_patch(&abs, &op.path)?;
        let mut content = file.text;
        let mut hunks: Vec<Vec<String>> = Vec::new();
        let mut buffer: Vec<String> = Vec::new();
        for line in &op.lines {
            if line.starts_with("@@") {
                if !buffer.is_empty() {
                    hunks.push(std::mem::take(&mut buffer));
                }
                continue;
            }
            buffer.push(line.clone());
        }
        if !buffer.is_empty() {
            hunks.push(buffer);
        }
        if hunks.is_empty() {
            hunks.push(op.lines.clone());
        }
        for hunk in hunks {
            if hunk.iter().all(|line| line.trim().is_empty()) {
                continue;
            }
            content = apply_hunk(&content, &hunk)?;
        }
        reject_symlink_target(&abs)
            .map_err(|_| format!("patch path escapes workspace: {}", op.path))?;
        fs::write(&abs, encode_text_file(&content, file.encoding))
            .map_err(|err| node_open_error(&abs, &err))?;
        done.push(format!("updated {}", op.path));
    }
    Ok(done)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("waw-patch-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn applies_update_to_crlf_file() {
        let root = temp_root("crlf");
        let root_str = root.to_string_lossy().to_string();
        fs::write(root.join("a.txt"), "one\r\ntwo\r\n").unwrap();
        let done = apply_codex_patch(
            &root_str,
            "*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+three\n*** End Patch",
        )
        .unwrap();
        println!("done {:?}", done);
        assert_eq!(fs::read(root.join("a.txt")).unwrap(), b"one\r\nthree\r\n");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn applies_codex_add_update_delete() {
        let root = temp_root("codex");
        let root_str = root.to_string_lossy().to_string();
        fs::write(root.join("old.txt"), "hello\nworld\n").unwrap();
        let done = apply_codex_patch(
            &root_str,
            "*** Begin Patch\n*** Update File: old.txt\n@@\n hello\n-world\n+there\n*** Add File: new.txt\n+new\n*** Delete File: old.txt\n*** End Patch\n",
        )
        .unwrap();
        assert_eq!(
            done,
            vec!["updated old.txt", "added new.txt", "deleted old.txt"]
        );
        assert_eq!(fs::read_to_string(root.join("new.txt")).unwrap(), "new\n");
        assert!(!root.join("old.txt").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn refuses_context_and_escapes() {
        let root = temp_root("refuse");
        let root_str = root.to_string_lossy().to_string();
        fs::write(root.join("a.txt"), "a\r\nb\r\n").unwrap();
        let err = apply_codex_patch(
            &root_str,
            "*** Begin Patch\n*** Update File: a.txt\n@@\n-zzz\n+b\n*** End Patch\n",
        )
        .unwrap_err();
        assert_eq!(err, "codex hunk context not found in file");
        let err = apply_codex_patch(
            &root_str,
            "*** Begin Patch\n*** Add File: ../outside\n+x\n*** End Patch\n",
        )
        .unwrap_err();
        assert!(err.contains("patch path escapes workspace"));
        // Win32 alias segments and absolute paths are refused too.
        for bad in [".. /outside", "foo./outside", "NUL", "/etc/passwd"] {
            let err = apply_codex_patch(
                &root_str,
                &format!("*** Begin Patch\n*** Add File: {bad}\n+x\n*** End Patch"),
            )
            .unwrap_err();
            assert!(
                err.contains("patch path escapes workspace"),
                "unexpected error for {bad:?}: {err}"
            );
        }
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_to_write_through_symlink_target() {
        use std::os::unix::fs::symlink;

        let root = temp_root("symlink");
        let outside = temp_root("symlink-outside");
        fs::write(outside.join("target.txt"), "before").unwrap();
        symlink(outside.join("target.txt"), root.join("link.txt")).unwrap();
        let root_str = root.to_string_lossy().to_string();
        let err = apply_codex_patch(
            &root_str,
            "*** Begin Patch\n*** Add File: link.txt\n+after\n*** End Patch",
        )
        .unwrap_err();
        assert!(err.contains("patch path escapes workspace"));
        assert_eq!(
            fs::read_to_string(outside.join("target.txt")).unwrap(),
            "before"
        );
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }
}
