//! `code::map`: the codemap CLI invocation, mirroring `desktop/code.ts`.
//!
//! The tool is read-only and its semantics live in the argv and output, not in
//! host state. `code::syntax` stays in TS: it embeds the tree-sitter engine and
//! is a different tool.

use serde_json::Value;
use std::env;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::fs::resolve_against_root;
use super::result::{arg_string, ToolResult};
use crate::shell::{self, Flavor, ShellTarget};

const ACTIONS: [&str; 4] = ["structure", "deps", "importers", "diff"];
const DEFAULT_EXCLUDE: &str = "node_modules,dist,.git,coverage,.turbo,.codemap";
const TIMEOUT_MS: u64 = 60_000;
const MAX_OUTPUT: usize = 65_536;

fn merge_exclude(extra: &str) -> String {
    let mut parts: Vec<String> = DEFAULT_EXCLUDE.split(',').map(str::to_string).collect();
    for part in extra
        .split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
    {
        if !parts.iter().any(|existing| existing == part) {
            parts.push(part.to_string());
        }
    }
    parts.join(",")
}

fn quote_cmd(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

pub fn build_command(bin: &str, argv: &[String], target: &ShellTarget) -> String {
    let quote = |value: &str| {
        if target.name == "cmd" {
            quote_cmd(value)
        } else {
            shell::shell_quote(value, target.flavor)
        }
    };
    let program = if target.flavor == Flavor::Pwsh {
        format!("& {}", quote(bin))
    } else {
        quote(bin)
    };
    let mut parts = vec![program];
    parts.extend(argv.iter().map(|arg| quote(arg)));
    parts.join(" ")
}

fn path_delimiter() -> char {
    if cfg!(windows) {
        ';'
    } else {
        ':'
    }
}

fn home_dir() -> PathBuf {
    if let Ok(home) = env::var("HOME") {
        if !home.trim().is_empty() {
            return PathBuf::from(home);
        }
    }
    if let Ok(profile) = env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return PathBuf::from(profile);
        }
    }
    PathBuf::from(".")
}

pub fn run(args: &Value, workspace_root: &Path) -> ToolResult {
    let action_raw = {
        let raw = arg_string(args, "action");
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            "structure".to_string()
        } else {
            trimmed.to_string()
        }
    };
    if !ACTIONS.contains(&action_raw.as_str()) {
        return ToolResult::error(format!(
            "invalid action: {action_raw} (use {})",
            ACTIONS.join("|")
        ));
    }
    let file = arg_string(args, "file").trim().to_string();
    if action_raw == "importers" && file.is_empty() {
        return ToolResult::error("importers requires file (relative path of the source file)");
    }

    let raw_path = arg_string(args, "path").trim().to_string();
    let target = if raw_path.is_empty() {
        workspace_root.to_path_buf()
    } else {
        match resolve_against_root(workspace_root, &raw_path) {
            Ok(path) => path,
            Err(reason) => return ToolResult::error(reason),
        }
    };

    let mut argv: Vec<String> = Vec::new();
    if action_raw == "deps" {
        argv.push("--deps".into());
    }
    if action_raw == "diff" {
        let reference = arg_string(args, "ref").trim().to_string();
        argv.push("--diff".into());
        argv.push("--ref".into());
        argv.push(if reference.is_empty() {
            "main".into()
        } else {
            reference
        });
    }
    if action_raw == "importers" {
        argv.push("--importers".into());
        argv.push(file);
    }
    let depth = args
        .get("depth")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite());
    if let Some(depth) = depth.filter(|value| *value > 0.0) {
        argv.push("--depth".into());
        argv.push((depth.floor().min(32.0) as i64).to_string());
    } else if action_raw == "structure" {
        argv.push("--depth".into());
        argv.push("4".into());
    } else if action_raw == "importers" {
        argv.push("--depth".into());
        argv.push("2".into());
    }
    argv.push("--exclude".into());
    argv.push(merge_exclude(
        &arg_string(args, "exclude").trim().to_string(),
    ));
    let only = arg_string(args, "only").trim().to_string();
    if !only.is_empty() {
        argv.push("--only".into());
        argv.push(only);
    }
    if args.get("json") == Some(&Value::Bool(true)) {
        argv.push("--json".into());
    }
    argv.push(target.to_string_lossy().to_string());

    let bin = env::var("CODEMAP_BIN")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "codemap".to_string());
    let go_bin = env::var("GOBIN")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            home_dir()
                .join("go")
                .join("bin")
                .to_string_lossy()
                .to_string()
        });
    let path = format!(
        "{}{delimiter}{}{delimiter}{}{delimiter}{}",
        home_dir().join(".waw").join("bin").to_string_lossy(),
        home_dir().join(".local").join("bin").to_string_lossy(),
        go_bin,
        env::var("PATH").unwrap_or_default(),
        delimiter = path_delimiter()
    );
    let shell_target = shell::resolve_target();
    let command = build_command(&bin, &argv, &shell_target);
    let run = shell::run(
        &command,
        &workspace_root.to_string_lossy(),
        Some(&path),
        Duration::from_millis(TIMEOUT_MS),
        MAX_OUTPUT,
    );
    if run.timed_out {
        return ToolResult::error("[timed out] codemap did not finish in 60s");
    }
    if run.exit_code != Some(0) {
        let detail = [run.stdout.trim(), run.stderr.trim()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let text = if detail.is_empty() {
            "codemap CLI not found. Install it or set CODEMAP_BIN on PATH.".to_string()
        } else {
            detail
        };
        return ToolResult::error(text);
    }
    let body = run.stdout.trim();
    let body = if body.is_empty() { "(empty)" } else { body };
    let suffix = if run.truncated { "[truncated]" } else { "" };
    let text = if suffix.is_empty() {
        body.to_string()
    } else {
        format!("{body}\n{suffix}")
    };
    ToolResult::text(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_excludes_without_duplicates() {
        assert_eq!(
            merge_exclude("dist,foo"),
            "node_modules,dist,.git,coverage,.turbo,.codemap,foo"
        );
    }

    #[test]
    fn builds_posix_command() {
        let target = shell::target_for("sh");
        let command = build_command("my bin", &["--deps".into(), "a b".into()], &target);
        assert_eq!(command, "'my bin' '--deps' 'a b'");
    }
}
