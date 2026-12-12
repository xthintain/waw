//! Native `bdy::*` execution.
//!
//! The definitions stay in TS; this only mirrors the argument normalisation and
//! user-facing error translation from `tui/src/agent/tools/desktop/bdy.ts`.
//! Every call goes through the one `BdyHost` owned by this sidecar.

use serde_json::{json, Map, Value};

use crate::bdy_host::{self, BdyHost};
use crate::tools::result::{js_string, ToolResult};

const READ_TIMEOUT_MS: u64 = 20_000;
const MUTATE_TIMEOUT_MS: u64 = 60_000;

pub fn is_bdy(name: &str) -> bool {
    matches!(
        name,
        "bdy::ls" | "bdy::search" | "bdy::mkdir" | "bdy::rm" | "bdy::cp" | "bdy::mv"
    )
}

pub fn run(name: &str, args: &Value, host: &BdyHost, config_dir: &str) -> ToolResult {
    if config_dir.trim().is_empty() {
        return ToolResult::error(format!(
            "{name}：当前宿主未接线 bdy-core（网盘命令需要宿主拥有 bdy-core 子进程）。CLI 与未注入该端口的宿主都会这样回答；桌面宿主提供该能力。"
        ));
    }
    let unavailable = format!("{name}：{}", bdy_host::unavailable_reason());
    if !bdy_host::available() {
        return ToolResult::error(unavailable);
    }
    match dispatch(name, args, host, config_dir) {
        Ok(value) => ToolResult::json(&value),
        Err(BdyError::Missing(text)) => ToolResult::error(text),
        Err(BdyError::Failed(text)) => ToolResult::json_error(&json!({ "error": text })),
    }
}

enum BdyError {
    Missing(String),
    Failed(String),
}

fn dispatch(name: &str, args: &Value, host: &BdyHost, config_dir: &str) -> Result<Value, BdyError> {
    let space = space_of(args.get("space"));
    match name {
        "bdy::ls" => {
            let mut params = Map::new();
            let path = arg_text(args.get("path"));
            if !path.is_empty() {
                params.insert("path".into(), json!(path));
            }
            if let Some(space) = space {
                params.insert("space".into(), json!(space));
            }
            call(
                host,
                config_dir,
                name,
                "netdisk.ls",
                Value::Object(params),
                READ_TIMEOUT_MS,
            )
        }
        "bdy::search" => {
            let key = arg_text(args.get("key"));
            if key.is_empty() {
                return Err(BdyError::Missing("key is required".into()));
            }
            let mut params = Map::new();
            params.insert("key".into(), json!(key));
            let path = arg_text(args.get("path"));
            if !path.is_empty() {
                params.insert("path".into(), json!(path));
            }
            if let Some(space) = space {
                params.insert("space".into(), json!(space));
            }
            call(
                host,
                config_dir,
                name,
                "netdisk.search",
                Value::Object(params),
                READ_TIMEOUT_MS,
            )
        }
        "bdy::mkdir" => {
            let path = arg_text(args.get("path"));
            if path.is_empty() {
                return Err(BdyError::Missing("path is required".into()));
            }
            let mut params = Map::new();
            params.insert("path".into(), json!(path));
            if let Some(parents) = args.get("parents").and_then(Value::as_bool) {
                params.insert("parents".into(), json!(parents));
            }
            if let Some(space) = space {
                params.insert("space".into(), json!(space));
            }
            call(
                host,
                config_dir,
                name,
                "netdisk.mkdir",
                Value::Object(params),
                MUTATE_TIMEOUT_MS,
            )
        }
        "bdy::rm" => {
            let paths: Vec<String> = args
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|path| !path.trim().is_empty())
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let path = arg_text(args.get("path"));
            if paths.is_empty() && path.is_empty() {
                return Err(BdyError::Missing("path or paths is required".into()));
            }
            let mut params = Map::new();
            if !path.is_empty() {
                params.insert("path".into(), json!(path));
            }
            if !paths.is_empty() {
                params.insert("paths".into(), json!(paths));
            }
            if let Some(space) = space {
                params.insert("space".into(), json!(space));
            }
            call(
                host,
                config_dir,
                name,
                "netdisk.rm",
                Value::Object(params),
                MUTATE_TIMEOUT_MS,
            )
        }
        "bdy::cp" | "bdy::mv" => {
            let from = arg_text(args.get("from"));
            let to = arg_text(args.get("to"));
            if from.is_empty() || to.is_empty() {
                return Err(BdyError::Missing("from and to are required".into()));
            }
            let mut params = Map::new();
            params.insert("from".into(), json!(from));
            params.insert("to".into(), json!(to));
            if let Some(space) = space {
                params.insert("space".into(), json!(space));
            }
            let method = if name == "bdy::cp" {
                "netdisk.cp"
            } else {
                "netdisk.mv"
            };
            call(
                host,
                config_dir,
                name,
                method,
                Value::Object(params),
                MUTATE_TIMEOUT_MS,
            )
        }
        _ => Err(BdyError::Failed(format!("unknown bdy tool: {name}"))),
    }
}

fn call(
    host: &BdyHost,
    config_dir: &str,
    tool_name: &str,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, BdyError> {
    host.call(config_dir, method, Some(params), timeout_ms, false)
        .map_err(|err| {
            if err.starts_with("__bdy_timeout__:") {
                BdyError::Failed(netdisk_error_text(tool_name, "timed out"))
            } else {
                BdyError::Failed(netdisk_error_text(tool_name, &err))
            }
        })
}

/// `String(args.x ?? '')`, then trim. `js_string` preserves JS spelling for the
/// non-string cases; null/missing are the only ones TS folds to ''.
fn arg_text(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value).trim().to_string(),
    }
}

fn space_of(value: Option<&Value>) -> Option<&'static str> {
    let text = match value {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value).trim().to_lowercase(),
    };
    match text.as_str() {
        "home" => Some("home"),
        "cmd" => Some("cmd"),
        _ => None,
    }
}

fn netdisk_error_text(name: &str, message: &str) -> String {
    let lower = message.to_lowercase();
    if lower.contains("waiting for netdisk credentials") {
        return format!("{name}：未登录百度网盘。请打开 设置 → 百度网盘 扫码登录后重试。");
    }
    if lower.contains("netdisk credentials expired") {
        return format!("{name}：网盘凭据已过期，请在 设置 → 百度网盘 重新扫码登录。");
    }
    if lower.contains("timeout") || lower.contains("timed out") || lower.contains("time out") {
        return format!(
            "{name}：网盘请求超时，未确认是否已生效。先用 bdy::ls 核对目标目录，再决定是否重试（重复的 rm/cp/mv 会产生第二次操作）。"
        );
    }
    format!("{name}：{message}")
}
