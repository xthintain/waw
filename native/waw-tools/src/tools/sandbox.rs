//! `sandbox::envd`: the Docker CLI half of the local E2B envd container.
//! The command construction and result shape mirror
//! `tui/src/agent/tools/desktop/sandbox.ts`; no sandbox daemon is embedded here.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::result::{arg_string, js_number, number_to_string, ToolResult};
use crate::shell;

const ENVD_CONTAINER: &str = "envd";
const ENVD_IMAGE: &str = "envd-debug";
const ENVD_PORT: &str = "49983";
const ENVD_ACTIONS: [&str; 5] = ["status", "start", "stop", "restart", "logs"];
const TIMEOUT_MS: u64 = 20_000;
const MAX_OUTPUT: usize = 32_768;

fn json_error(message: impl Into<String>) -> ToolResult {
    ToolResult::json_error(&json!({ "error": message.into() }))
}

struct DockerRun {
    exit_code: i32,
    stdout: String,
    stderr: String,
}

fn run_docker(root: &Path, command: &str) -> DockerRun {
    let run = shell::run(
        command,
        &root.to_string_lossy(),
        None,
        Duration::from_millis(TIMEOUT_MS),
        MAX_OUTPUT,
    );
    DockerRun {
        exit_code: run.exit_code.unwrap_or(1),
        stdout: run.stdout,
        stderr: run.stderr,
    }
}

fn action_of(args: &Value) -> String {
    arg_string(args, "action").trim().to_string()
}

pub fn envd(args: &Value, workspace_root: &Path) -> ToolResult {
    let action = action_of(args);
    if !ENVD_ACTIONS.contains(&action.as_str()) {
        return ToolResult::error(format!("action 必须为 {}", ENVD_ACTIONS.join(" | ")));
    }
    let ps = run_docker(
        workspace_root,
        &format!(
            "docker ps -a --filter name=^/{ENVD_CONTAINER}$ --format '{{{{.ID}}}}|{{{{.State}}}}|{{{{.Status}}}}|{{{{.Image}}}}'"
        ),
    );
    if ps.exit_code != 0 {
        return json_error(if ps.stderr.is_empty() {
            "docker unavailable".to_string()
        } else {
            ps.stderr
        });
    }
    let row = ps.stdout.trim().to_string();
    let parts: Vec<&str> = if row.is_empty() {
        Vec::new()
    } else {
        row.split('|').collect()
    };
    let (id, state, status, image) = (
        parts.first().copied().unwrap_or(""),
        parts.get(1).copied().unwrap_or(""),
        parts.get(2).copied().unwrap_or(""),
        parts.get(3).copied().unwrap_or(""),
    );
    if action == "status" {
        if row.is_empty() {
            return ToolResult::json(&json!({
                "action": action,
                "container": ENVD_CONTAINER,
                "running": false,
                "exists": false
            }));
        }
        return ToolResult::json(&json!({
            "action": action,
            "container": ENVD_CONTAINER,
            "id": id,
            "state": state,
            "status": status,
            "image": image,
            "running": state == "running",
            "exists": true
        }));
    }
    if action == "start" {
        if !row.is_empty() {
            let started = run_docker(workspace_root, &format!("docker start {ENVD_CONTAINER}"));
            if started.exit_code != 0 {
                return json_error(if started.stderr.is_empty() {
                    "docker start failed".to_string()
                } else {
                    started.stderr
                });
            }
            return ToolResult::json(&json!({
                "action": action,
                "container": ENVD_CONTAINER,
                "created": false,
                "started": true
            }));
        }
        let created = run_docker(
            workspace_root,
            &format!(
                "docker run -d -it --name {ENVD_CONTAINER} -p {ENVD_PORT}:{ENVD_PORT} {ENVD_IMAGE} /usr/bin/envd -isnotfc -verbose"
            ),
        );
        if created.exit_code != 0 {
            return json_error(if created.stderr.is_empty() {
                "docker run failed".to_string()
            } else {
                created.stderr
            });
        }
        return ToolResult::json(&json!({
            "action": action,
            "container": ENVD_CONTAINER,
            "created": true,
            "started": true
        }));
    }
    if row.is_empty() {
        return json_error(format!("container not found: {ENVD_CONTAINER}"));
    }
    if action == "logs" {
        let raw = js_number(args.get("tail"));
        let tail = if !raw.is_nan() && raw != 0.0 {
            raw
        } else {
            50.0
        }
        .clamp(1.0, 5000.0);
        let logs = run_docker(
            workspace_root,
            &format!(
                "docker logs --tail {} {ENVD_CONTAINER}",
                number_to_string(tail)
            ),
        );
        if logs.exit_code != 0 {
            return json_error(if logs.stderr.is_empty() {
                "docker logs failed".to_string()
            } else {
                logs.stderr
            });
        }
        let joined = [logs.stdout.as_str(), logs.stderr.as_str()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let tail_value = if tail.fract() == 0.0 {
            json!(tail as i64)
        } else {
            json!(tail)
        };
        return ToolResult::json(&json!({
            "action": action,
            "container": ENVD_CONTAINER,
            "tail": tail_value,
            "logs": joined
        }));
    }
    let command = if action == "stop" { "stop" } else { "restart" };
    let result = run_docker(
        workspace_root,
        &format!("docker {command} {ENVD_CONTAINER}"),
    );
    if result.exit_code != 0 {
        return json_error(if result.stderr.is_empty() {
            format!("docker {command} failed")
        } else {
            result.stderr
        });
    }
    if action == "stop" {
        ToolResult::json(&json!({
            "action": action,
            "container": ENVD_CONTAINER,
            "stopped": true
        }))
    } else {
        ToolResult::json(&json!({
            "action": action,
            "container": ENVD_CONTAINER,
            "restarted": true
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_an_unknown_action() {
        let result = envd(&json!({ "action": "nope" }), Path::new("."));
        assert_eq!(result.is_error, Some(true));
    }
}
