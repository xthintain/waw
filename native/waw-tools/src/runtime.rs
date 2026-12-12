use crate::bdy_host::{BdyHost, BdyRpcParams};
use crate::protocol::{Request, Response};
use crate::shell_jobs::JobRegistry;
use crate::tools::result::ToolResult;
use crate::tools::{catalog, ToolFn};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

const PROTOCOL_VERSION: u32 = 1;
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone)]
pub struct Runtime {
    tools: HashMap<&'static str, ToolFn>,
    /// Cancellation flags by call id. A `cancel` can arrive before the call
    /// thread has registered itself, so ids seen early are remembered in
    /// `cancelled` and applied when the call starts.
    inflight: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    cancelled: Arc<Mutex<HashSet<String>>>,
    jobs: Arc<JobRegistry>,
    bdy: Arc<BdyHost>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CallParams {
    name: String,
    #[serde(default)]
    args: Value,
    workspace_root: Option<String>,
    session_id: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    host: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelParams {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellStartParams {
    command: String,
    cwd: String,
    #[serde(default)]
    env: HashMap<String, String>,
    #[serde(default)]
    shell: Option<String>,
    #[serde(default)]
    max_output_bytes: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellPollParams {
    id: String,
    #[serde(default)]
    out_since: u64,
    #[serde(default)]
    err_since: u64,
    #[serde(default)]
    max_output_bytes: Option<usize>,
    #[serde(default)]
    tail_bytes: Option<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShellKillParams {
    id: String,
    #[serde(default)]
    reason: Option<String>,
}

impl Runtime {
    pub fn new() -> Self {
        let mut tools = HashMap::new();
        for (name, handler) in catalog() {
            tools.insert(name, handler);
        }
        Self {
            tools,
            inflight: Arc::new(Mutex::new(HashMap::new())),
            cancelled: Arc::new(Mutex::new(HashSet::new())),
            jobs: Arc::new(JobRegistry::new()),
            bdy: Arc::new(BdyHost::new()),
        }
    }

    pub fn shutdown(&self) {
        self.jobs.shutdown_all();
        self.bdy.shutdown();
    }

    pub fn handle(&self, expected_token: &str, request: Request) -> Response {
        let id = request.id.clone();
        if !expected_token.is_empty() && request.token != expected_token {
            return Response::error(id, "invalid token");
        }
        match request.method.as_str() {
            "ping" => Response::ok(id, json!({ "pong": true })),
            "hello" => {
                let mut names: Vec<&str> = self.tools.keys().copied().collect();
                for name in [
                    "bdy::ls",
                    "bdy::search",
                    "bdy::mkdir",
                    "bdy::rm",
                    "bdy::cp",
                    "bdy::mv",
                ] {
                    names.push(name);
                }
                // `skill::read` is dispatched specially (it needs the host's
                // resolved book metadata), so it is not in the function map.
                names.push("skill::read");
                names.sort_unstable();
                Response::ok(
                    id,
                    json!({
                        "protocol": PROTOCOL_VERSION,
                        "version": VERSION,
                        "tools": names,
                    }),
                )
            }
            "bdy.stop" => {
                self.bdy.stop();
                Response::ok(id, json!({ "ok": true }))
            }
            "bdy.rpc" => {
                let params: BdyRpcParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => return Response::error(id, format!("invalid params: {err}")),
                };
                match self.bdy.call(
                    &params.config_dir,
                    &params.method,
                    params.params,
                    params.timeout_ms.unwrap_or(60_000),
                    params.recycle_on_timeout,
                ) {
                    Ok(result) => Response::ok(id, result),
                    Err(err) => Response::error(id, err),
                }
            }
            "shell.start" => {
                let params: ShellStartParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => return Response::error(id, format!("invalid params: {err}")),
                };
                let env: Vec<(String, String)> = params.env.into_iter().collect();
                match self.jobs.start(
                    &params.command,
                    &params.cwd,
                    &env,
                    params.shell.as_deref(),
                    params.max_output_bytes.unwrap_or(32_768),
                ) {
                    Ok(outcome) => Response::ok(id, json!(outcome)),
                    Err(err) => Response::error(id, err),
                }
            }
            "shell.poll" => {
                let params: ShellPollParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => return Response::error(id, format!("invalid params: {err}")),
                };
                match self.jobs.poll(
                    &params.id,
                    params.out_since,
                    params.err_since,
                    params.max_output_bytes.unwrap_or(32_768),
                    params.tail_bytes.unwrap_or(32_768),
                ) {
                    Ok(outcome) => Response::ok(id, json!(outcome)),
                    Err(err) => Response::error(id, err),
                }
            }
            "shell.kill" => {
                let params: ShellKillParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => return Response::error(id, format!("invalid params: {err}")),
                };
                match self
                    .jobs
                    .kill(&params.id, params.reason.as_deref().unwrap_or("task-kill"))
                {
                    Ok(()) => Response::ok(id, json!({ "ok": true })),
                    Err(err) => Response::error(id, err),
                }
            }
            "call" => {
                let params: CallParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => {
                        return Response::ok(
                            id,
                            json!(ToolResult::error(format!("invalid params: {err}"))),
                        )
                    }
                };
                let workspace_root = params
                    .workspace_root
                    .filter(|root| !root.trim().is_empty())
                    .map(PathBuf::from)
                    .unwrap_or_else(|| {
                        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
                    });
                let _ = (params.session_id, params.timeout_ms);
                let bdy_result = if crate::tools::bdy::is_bdy(&params.name) {
                    let config_dir = params
                        .host
                        .as_ref()
                        .and_then(|host| host.get("configDir"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    Some(crate::tools::bdy::run(
                        &params.name,
                        &params.args,
                        &self.bdy,
                        config_dir,
                    ))
                } else {
                    None
                };
                let handler = if bdy_result.is_some() || params.name == "skill::read" {
                    None
                } else {
                    match self.tools.get(params.name.as_str()) {
                        Some(handler) => Some(*handler),
                        None => {
                            return Response::ok(
                                id,
                                json!(ToolResult::error(format!(
                                    "unknown tool (not implemented in waw-tools): {}",
                                    params.name
                                ))),
                            )
                        }
                    }
                };
                let flag = Arc::new(AtomicBool::new(false));
                if self
                    .cancelled
                    .lock()
                    .map(|mut seen| seen.remove(&id))
                    .unwrap_or(false)
                {
                    flag.store(true, Ordering::SeqCst);
                }
                if let Ok(mut inflight) = self.inflight.lock() {
                    inflight.insert(id.clone(), flag.clone());
                }
                crate::shell::set_cancel(Some(flag));
                let result = match bdy_result {
                    Some(result) => result,
                    None => match handler {
                        Some(handler) => handler(&params.args, &workspace_root),
                        None => crate::tools::skill::read(&params.args, params.host.as_ref()),
                    },
                };
                crate::shell::set_cancel(None);
                if let Ok(mut inflight) = self.inflight.lock() {
                    inflight.remove(&id);
                }
                match serde_json::to_value(result) {
                    Ok(value) => Response::ok(id, value),
                    Err(err) => Response::error(id, format!("encode result: {err}")),
                }
            }
            "cancel" => {
                if let Ok(params) = serde_json::from_value::<CancelParams>(request.params) {
                    let flag = self
                        .inflight
                        .lock()
                        .ok()
                        .and_then(|inflight| inflight.get(&params.id).cloned());
                    if let Some(flag) = flag {
                        flag.store(true, Ordering::SeqCst);
                    } else if let Ok(mut seen) = self.cancelled.lock() {
                        // The call thread has not registered yet; remember the
                        // id so it starts cancelled instead of losing the race.
                        seen.insert(params.id);
                    }
                }
                Response::ok(id, json!({ "ok": true }))
            }
            other => Response::error(id, format!("unknown method: {other}")),
        }
    }
}
