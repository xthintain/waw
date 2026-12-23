use crate::bdy_host::{BdyHost, BdyRpcParams};
use crate::protocol::{Request, Response};
use crate::shell_jobs::JobRegistry;
use crate::tools::result::ToolResult;
use crate::tools::{catalog, ToolFn};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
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
    /// Canonical workspace roots registered by `hello` / `allow_root`.
    /// `None` keeps legacy permissive mode for standalone parity callers that
    /// never register roots; `Some(roots)` enforces containment on `call` and
    /// `shell.start` (including `Some(vec![])` as deny-all).
    allowed_roots: Arc<Mutex<Option<Vec<PathBuf>>>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct HelloParams {
    workspace_root: Option<String>,
    allowed_roots: Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct AllowRootParams {
    root: Option<String>,
    roots: Option<Vec<String>>,
}

fn canonicalize_root(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("empty root path".to_string());
    }
    crate::tools::path_fence::canonicalize_best_effort(Path::new(trimmed))
}

fn append_unique_root(roots: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !roots
        .iter()
        .any(|existing| crate::tools::path_fence::paths_equal_canonical(existing, &candidate))
    {
        roots.push(candidate);
    }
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
            allowed_roots: Arc::new(Mutex::new(None)),
        }
    }

    fn allowed_roots_snapshot(&self) -> Option<Vec<PathBuf>> {
        self.allowed_roots.lock().ok().and_then(|guard| guard.clone())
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
                let params: HelloParams = if request.params.is_null() {
                    HelloParams::default()
                } else {
                    match serde_json::from_value(request.params) {
                        Ok(params) => params,
                        Err(err) => return Response::error(id, format!("invalid params: {err}")),
                    }
                };
                if params.allowed_roots.is_some() || params.workspace_root.is_some() {
                    let mut next_roots = Vec::new();
                    if let Some(root) = params.workspace_root.as_deref() {
                        if !root.trim().is_empty() {
                            match canonicalize_root(root) {
                                Ok(canon) => append_unique_root(&mut next_roots, canon),
                                Err(err) => {
                                    return Response::error(
                                        id,
                                        format!("invalid workspaceRoot: {err}"),
                                    )
                                }
                            }
                        }
                    }
                    if let Some(list) = params.allowed_roots {
                        for raw in list {
                            match canonicalize_root(&raw) {
                                Ok(canon) => append_unique_root(&mut next_roots, canon),
                                Err(err) => {
                                    return Response::error(
                                        id,
                                        format!("invalid allowedRoot: {err}"),
                                    )
                                }
                            }
                        }
                    }
                    if let Ok(mut guard) = self.allowed_roots.lock() {
                        *guard = Some(next_roots);
                    }
                }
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
            "allow_root" => {
                let params: AllowRootParams = match serde_json::from_value(request.params) {
                    Ok(params) => params,
                    Err(err) => return Response::error(id, format!("invalid params: {err}")),
                };
                let mut additions = Vec::new();
                if let Some(raw) = params.root {
                    match canonicalize_root(&raw) {
                        Ok(canon) => append_unique_root(&mut additions, canon),
                        Err(err) => return Response::error(id, format!("invalid root: {err}")),
                    }
                }
                if let Some(list) = params.roots {
                    for raw in list {
                        match canonicalize_root(&raw) {
                            Ok(canon) => append_unique_root(&mut additions, canon),
                            Err(err) => return Response::error(id, format!("invalid root: {err}")),
                        }
                    }
                }
                if let Ok(mut guard) = self.allowed_roots.lock() {
                    let roots = guard.get_or_insert_with(Vec::new);
                    for canon in additions {
                        append_unique_root(roots, canon);
                    }
                }
                Response::ok(id, json!({ "ok": true }))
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
                if let Some(roots) = self.allowed_roots_snapshot() {
                    let canonical = match crate::tools::path_fence::canonicalize_best_effort(
                        Path::new(&params.cwd),
                    ) {
                        Ok(path) => path,
                        Err(err) => {
                            return Response::error(id, format!("cwd cannot be resolved: {err}"))
                        }
                    };
                    if !roots
                        .iter()
                        .any(|allowed| crate::tools::path_fence::within_root(allowed, &canonical))
                    {
                        return Response::error(
                            id,
                            format!("cwd not in allowed roots: {}", params.cwd),
                        );
                    }
                }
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
                let allowed = self.allowed_roots_snapshot();
                let raw_workspace_root = params
                    .workspace_root
                    .map(|root| root.trim().to_string())
                    .filter(|root| !root.is_empty());
                let workspace_root = match (allowed, raw_workspace_root) {
                    (Some(_), None) => {
                        return Response::ok(
                            id,
                            json!(ToolResult::error(
                                "workspaceRoot is required when allowedRoots are configured"
                            )),
                        )
                    }
                    (Some(roots), Some(raw)) => {
                        let candidate = PathBuf::from(&raw);
                        let canonical_ws =
                            match crate::tools::path_fence::canonicalize_best_effort(&candidate) {
                                Ok(path) => path,
                                Err(err) => {
                                    return Response::ok(
                                        id,
                                        json!(ToolResult::error(format!(
                                            "workspaceRoot cannot be resolved: {err}"
                                        ))),
                                    )
                                }
                            };
                        if !roots.iter().any(|allowed| {
                            crate::tools::path_fence::within_root(allowed, &canonical_ws)
                        }) {
                            return Response::ok(
                                id,
                                json!(ToolResult::error(format!(
                                    "workspaceRoot not in allowed roots: {}",
                                    candidate.display()
                                ))),
                            );
                        }
                        candidate
                    }
                    (None, Some(raw)) => PathBuf::from(raw),
                    (None, None) => std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
                };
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("clock")
                .as_nanos();
            let dir = std::env::temp_dir().join(format!(
                "waw-runtime-roots-{tag}-{}-{stamp}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn req(id: &str, method: &str, params: Value) -> Request {
        Request {
            id: id.to_string(),
            method: method.to_string(),
            token: String::new(),
            params,
        }
    }

    fn call_result_error(response: &Response) -> Option<String> {
        let result = response.result.as_ref()?;
        if result.get("isError").and_then(Value::as_bool) != Some(true) {
            return None;
        }
        result
            .get("content")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
            .and_then(|item| item.get("text"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
    }

    #[test]
    fn permissive_legacy_mode_allows_calls_without_hello_roots() {
        let dir = TempDir::new("legacy");
        let runtime = Runtime::new();
        let hello = runtime.handle("", req("1", "hello", Value::Null));
        assert!(hello.ok);
        let resp = runtime.handle(
            "",
            req(
                "2",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "ok" },
                    "workspaceRoot": dir.0.to_string_lossy(),
                }),
            ),
        );
        assert!(resp.ok);
        assert_eq!(call_result_error(&resp), None);
    }

    #[test]
    fn hello_allowed_roots_rejects_out_of_root_call_and_shell_start() {
        let root1 = TempDir::new("r1");
        let root2 = TempDir::new("r2");
        let runtime = Runtime::new();
        let hello = runtime.handle(
            "",
            req(
                "1",
                "hello",
                json!({ "allowedRoots": [root1.0.to_string_lossy()] }),
            ),
        );
        assert!(hello.ok);

        let allowed_call = runtime.handle(
            "",
            req(
                "2",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "in" },
                    "workspaceRoot": root1.0.to_string_lossy(),
                }),
            ),
        );
        assert!(allowed_call.ok);
        assert_eq!(call_result_error(&allowed_call), None);

        let missing_ws = runtime.handle(
            "",
            req(
                "3",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "missing" },
                }),
            ),
        );
        assert!(missing_ws.ok);
        assert!(call_result_error(&missing_ws)
            .expect("error")
            .contains("workspaceRoot is required"));

        let denied_call = runtime.handle(
            "",
            req(
                "4",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "out" },
                    "workspaceRoot": root2.0.to_string_lossy(),
                }),
            ),
        );
        assert!(denied_call.ok);
        assert!(call_result_error(&denied_call)
            .expect("error")
            .contains("workspaceRoot not in allowed roots"));

        let denied_shell = runtime.handle(
            "",
            req(
                "5",
                "shell.start",
                json!({
                    "command": "echo nope",
                    "cwd": root2.0.to_string_lossy(),
                }),
            ),
        );
        assert!(!denied_shell.ok);
        assert!(denied_shell
            .error
            .as_deref()
            .unwrap_or("")
            .contains("cwd not in allowed roots"));
    }

    #[test]
    fn allow_root_dynamically_adds_second_root() {
        let root1 = TempDir::new("dyn1");
        let root2 = TempDir::new("dyn2");
        let runtime = Runtime::new();
        assert!(runtime
            .handle(
                "",
                req(
                    "1",
                    "hello",
                    json!({ "workspaceRoot": root1.0.to_string_lossy() }),
                ),
            )
            .ok);

        let before = runtime.handle(
            "",
            req(
                "2",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "before" },
                    "workspaceRoot": root2.0.to_string_lossy(),
                }),
            ),
        );
        assert!(call_result_error(&before)
            .expect("error")
            .contains("workspaceRoot not in allowed roots"));

        let grant = runtime.handle(
            "",
            req(
                "3",
                "allow_root",
                json!({ "root": root2.0.to_string_lossy() }),
            ),
        );
        assert!(grant.ok);

        let after = runtime.handle(
            "",
            req(
                "4",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "after" },
                    "workspaceRoot": root2.0.to_string_lossy(),
                }),
            ),
        );
        assert!(after.ok);
        assert_eq!(call_result_error(&after), None);
    }

    #[test]
    fn empty_allowed_roots_denies_all_calls() {
        let root = TempDir::new("empty");
        let runtime = Runtime::new();
        assert!(runtime
            .handle("", req("1", "hello", json!({ "allowedRoots": [] })))
            .ok);

        let denied = runtime.handle(
            "",
            req(
                "2",
                "call",
                json!({
                    "name": "misc::echo",
                    "args": { "text": "blocked" },
                    "workspaceRoot": root.0.to_string_lossy(),
                }),
            ),
        );
        assert!(denied.ok);
        assert!(call_result_error(&denied)
            .expect("error")
            .contains("workspaceRoot not in allowed roots"));

        let denied_shell = runtime.handle(
            "",
            req(
                "3",
                "shell.start",
                json!({
                    "command": "echo blocked",
                    "cwd": root.0.to_string_lossy(),
                }),
            ),
        );
        assert!(!denied_shell.ok);
        assert!(denied_shell
            .error
            .as_deref()
            .unwrap_or("")
            .contains("cwd not in allowed roots"));
    }
}
