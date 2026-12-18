//! `cmd::apply_patch`: the Codex path is local, the standard path is `git
//! apply` with the patch on stdin. Both must return the same text the TS
//! handler returns, including the invalid-patch hint.

use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::patch_text::{apply_codex_patch, looks_like_codex_patch, sanitize_apply_patch_args};
use super::result::{arg_string, ToolResult};
use crate::shell::is_cancelled;

const MAX_PATCH_BYTES: usize = 2 * 1024 * 1024;

struct GitApply {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

fn hint_on_invalid_patch(git_output: &str) -> String {
    [
        git_output.to_string(),
        "cmd::apply_patch 只有 patch 一个参数：标准 unified diff，或 Codex *** Begin Patch。"
            .to_string(),
        "JSON 参数里换行必须是真正的换行，不要写成两个字符 \\n。没有 --allow-empty。".to_string(),
    ]
    .into_iter()
    .filter(|line| !line.is_empty())
    .collect::<Vec<_>>()
    .join("\n")
}

fn spawn_git_error(err: &io::Error) -> String {
    match err.kind() {
        io::ErrorKind::NotFound => "spawn git ENOENT".to_string(),
        io::ErrorKind::PermissionDenied => "spawn git EACCES".to_string(),
        _ => format!("spawn git {err}"),
    }
}

fn run_git_apply(root: &str, patch: &str, extra: &[&str]) -> Result<GitApply, String> {
    let mut command = Command::new("git");
    command.args(["apply", "--whitespace=nowarn"]);
    command.args(extra);
    command.arg("-");
    command.current_dir(root);
    command.stdin(Stdio::piped());
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());
    command.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let mut child = command.spawn().map_err(|err| spawn_git_error(&err))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(patch.as_bytes())
            .map_err(|err| format!("write patch to git: {err}"))?;
    }
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(out) = stdout.as_mut() {
            let _ = out.read_to_end(&mut bytes);
        }
        bytes
    });
    let err_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(err) = stderr.as_mut() {
            let _ = err.read_to_end(&mut bytes);
        }
        bytes
    });
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|err| err.to_string())? {
            break status;
        }
        if is_cancelled() {
            let _ = child.kill();
            let _ = child.wait();
            let _ = out_reader.join();
            let _ = err_reader.join();
            return Err("The operation was aborted".to_string());
        }
        thread::sleep(Duration::from_millis(5));
    };
    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    Ok(GitApply {
        code: status.code(),
        stdout: String::from_utf8_lossy(&stdout).to_string(),
        stderr: String::from_utf8_lossy(&stderr).to_string(),
    })
}

enum ApplyFailure {
    Hint(String),
    Exception(String),
}

fn apply_patch(root: &str, patch: &str) -> Result<String, ApplyFailure> {
    if looks_like_codex_patch(patch) {
        let done = apply_codex_patch(root, patch).map_err(ApplyFailure::Exception)?;
        return Ok(if done.is_empty() {
            "patch applied successfully".to_string()
        } else {
            done.join("\n")
        });
    }
    let mut applied = run_git_apply(root, patch, &[]).map_err(ApplyFailure::Exception)?;
    if applied.code != Some(0) {
        applied = run_git_apply(root, patch, &["-p0"]).map_err(ApplyFailure::Exception)?;
    }
    let output = [applied.stdout.trim(), applied.stderr.trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    if applied.code != Some(0) {
        let no_valid = output.to_lowercase().contains("no valid patches in input");
        if no_valid && patch.split('\n').any(|line| line.starts_with("***")) {
            let done = apply_codex_patch(root, patch).map_err(ApplyFailure::Exception)?;
            return Ok(if done.is_empty() {
                "patch applied successfully".to_string()
            } else {
                done.join("\n")
            });
        }
        let detail = if output.is_empty() {
            format!(
                "apply_patch failed with exit code {}",
                applied.code.unwrap_or(-1)
            )
        } else {
            output
        };
        return Err(ApplyFailure::Hint(hint_on_invalid_patch(&detail)));
    }
    Ok(if output.is_empty() {
        "patch applied successfully".to_string()
    } else {
        output
    })
}

pub fn run(args: &Value, workspace_root: &Path) -> ToolResult {
    let sanitized = sanitize_apply_patch_args(args);
    let mut patch = arg_string(&sanitized, "patch");
    if patch.trim().is_empty() {
        return ToolResult::error("patch is required");
    }
    if patch.len() > MAX_PATCH_BYTES {
        return ToolResult::error(format!("patch exceeds {MAX_PATCH_BYTES} bytes"));
    }
    if !patch.ends_with('\n') {
        patch.push('\n');
    }
    let root = workspace_root.to_string_lossy().to_string();
    match apply_patch(&root, &patch) {
        Ok(text) => ToolResult::text(text),
        Err(ApplyFailure::Hint(text)) => ToolResult::error(text),
        Err(ApplyFailure::Exception(err)) => {
            ToolResult::error(format!("apply_patch failed: {err}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn runs_codex_update_on_crlf_file() {
        let root = std::env::temp_dir().join(format!("waw-apply-patch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), "one\r\ntwo\r\n").unwrap();
        let result = run(
            &json!({"patch":"*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+three\n*** End Patch"}),
            &root,
        );
        println!("{:?}", result);
        assert_eq!(
            std::fs::read(root.join("a.txt")).unwrap(),
            b"one\r\nthree\r\n"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn requires_a_patch() {
        let result = run(&json!({}), Path::new("."));
        assert_eq!(result.is_error, Some(true));
    }
}
