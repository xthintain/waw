//! Host-side tools that do not live in the native sidecar.
//!
//! `session::set_title` is the first such tool: Node implements it in the
//! service process against the session store, not in `native/waw-tools`. The
//! wrapper keeps the sidecar executor for every other name, so the advertised
//! 79-tool surface and each definition stay exactly as frozen.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use waw_agent::{BoxFuture, Cancellation, ToolCall, ToolError, ToolExecutor};
use waw_contracts::tools::{CallToolResult, ToolContent, ToolDefinition};
use waw_db::repos::llm_hub::LlmHubRepository;
use waw_db::repos::sessions::{SessionMemoryRepository, SessionRepository};
use waw_db::repos::workspace::WorkspaceSettingsRepository;

/// Session-title tool limits, frozen from `set-session-title.tool.ts`.
const DEFAULT_SESSION_TITLE: &str = "新会话";
const SESSION_TITLE_MAX_LEN: usize = 40;

#[derive(Clone)]
pub struct HostTools {
    inner: std::sync::Arc<dyn ToolExecutor>,
    sessions: SessionRepository,
    memory: SessionMemoryRepository,
    settings: WorkspaceSettingsRepository,
    llm_hub: LlmHubRepository,
    definitions: std::sync::Arc<Vec<ToolDefinition>>,
}

impl HostTools {
    pub fn new(
        inner: std::sync::Arc<dyn ToolExecutor>,
        sessions: SessionRepository,
        memory: SessionMemoryRepository,
        settings: WorkspaceSettingsRepository,
        llm_hub: LlmHubRepository,
        definitions: Vec<ToolDefinition>,
    ) -> Self {
        Self {
            inner,
            sessions,
            memory,
            settings,
            llm_hub,
            definitions: std::sync::Arc::new(definitions),
        }
    }

    async fn set_session_title(&self, call: &ToolCall) -> Result<CallToolResult, ToolError> {
        let Some(title) = call.args.get("title") else {
            return Ok(error_text("title must be a string"));
        };
        let Some(title) = title.as_str() else {
            return Ok(error_text("title must be a string"));
        };
        let normalized = match normalize_title(title) {
            Ok(title) => title,
            Err(message) => return Ok(error_text(message)),
        };
        if !self
            .sessions
            .rename(&call.context.user_id, &call.context.session_id, &normalized)
            .await
            .unwrap_or(false)
        {
            return Ok(error_text("session not found"));
        }
        Ok(CallToolResult {
            content: vec![ToolContent::Text {
                text: serde_json::json!({ "ok": true, "title": normalized }).to_string(),
            }],
            is_error: None,
            hooks: None,
        })
    }

    async fn list_models(&self) -> Result<CallToolResult, ToolError> {
        let snapshot = match self.llm_hub.load().await {
            Ok(snapshot) => snapshot,
            Err(_) => return Ok(error_text("llm hub unavailable")),
        };
        let active = snapshot.settings.active_model_id.clone();
        let providers: std::collections::HashMap<&str, &str> = snapshot
            .providers
            .iter()
            .map(|provider| (provider.id.as_str(), provider.name.as_str()))
            .collect();
        let models: Vec<serde_json::Value> = snapshot
            .models
            .iter()
            .map(|model| {
                serde_json::json!({
                    "id": model.id,
                    "modelId": model.model_id,
                    "label": model.label,
                    "providerId": model.provider_id,
                    "providerName": providers.get(model.provider_id.as_str()).copied(),
                    "active": active.as_deref() == Some(model.id.as_str()),
                })
            })
            .collect();
        let body = serde_json::json!({
            "activeModelId": active,
            "count": models.len(),
            "models": models,
        });
        let text = serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string());
        Ok(CallToolResult {
            content: vec![ToolContent::Text { text }],
            is_error: None,
            hooks: None,
        })
    }

    fn search_tools(&self, call: &ToolCall) -> CallToolResult {
        let q = call
            .args
            .get("q")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim();
        if q.is_empty() {
            return error_text("q is required");
        }
        let body = serde_json::json!({ "query": q, "count": 0, "hits": [] });
        let text = serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string());
        CallToolResult {
            content: vec![ToolContent::Text { text }],
            is_error: None,
            hooks: None,
        }
    }

    fn load_tools(&self, call: &ToolCall) -> CallToolResult {
        let mut names: Vec<String> = Vec::new();
        if let Some(name) = call.args.get("name").and_then(|value| value.as_str()) {
            let name = name.trim();
            if !name.is_empty() {
                names.push(name.to_owned());
            }
        }
        if let Some(items) = call.args.get("names").and_then(|value| value.as_array()) {
            for item in items {
                if let Some(name) = item.as_str() {
                    let name = name.trim();
                    if !name.is_empty() && !names.iter().any(|existing| existing == name) {
                        names.push(name.to_owned());
                    }
                }
            }
        }
        if names.is_empty() {
            return error_text("name or names is required");
        }
        let skipped: Vec<serde_json::Value> = names
            .iter()
            .map(|name| {
                let reason = if self
                    .definitions
                    .iter()
                    .any(|definition| definition.name == *name)
                {
                    "builtin tools are always available; not loadable via load_tools"
                } else {
                    "tool not found in registry（插件可能未连接）"
                };
                serde_json::json!({ "name": name, "reason": reason })
            })
            .collect();
        let body = serde_json::json!({
            "loaded": [],
            "skipped": skipped,
            "advertisedNow": [],
            "hint": "已加载工具将出现在后续轮次的 tools 列表中，可直接 function-call。",
        });
        let text = serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string());
        CallToolResult {
            content: vec![ToolContent::Text { text }],
            is_error: Some(true),
            hooks: None,
        }
    }

    async fn search_context(&self, call: &ToolCall) -> CallToolResult {
        let options =
            crate::search_context::options_from_args(&call.args, &call.context.session_id);
        match crate::search_context::search(
            &self.sessions,
            &self.memory,
            &call.context.user_id,
            &options,
        )
        .await
        {
            Ok(body) => {
                let text = serde_json::to_string_pretty(&body).unwrap_or_else(|_| body.to_string());
                CallToolResult {
                    content: vec![ToolContent::Text { text }],
                    is_error: None,
                    hooks: None,
                }
            }
            Err(error) => error_text(&error),
        }
    }

    async fn plan_get(&self, call: &ToolCall) -> CallToolResult {
        let root = crate::plan::workspace_root(&self.settings).await;
        let plan = crate::plan::read_plan(&root, &call.context.session_id);
        json_result(crate::plan::summary(plan.as_ref()), false)
    }

    async fn plan_update_todo(&self, call: &ToolCall) -> CallToolResult {
        let Some(todo_id) = call.args.get("todoId").and_then(|value| value.as_str()) else {
            return error_text("todoId must be a string");
        };
        let title = call.args.get("title").and_then(|value| value.as_str());
        let status = call.args.get("status").and_then(|value| value.as_str());
        let status = match status {
            None => None,
            Some("pending") => Some(waw_contracts::session::PlanTodoStatus::Pending),
            Some("in_progress") => Some(waw_contracts::session::PlanTodoStatus::InProgress),
            Some("completed") => Some(waw_contracts::session::PlanTodoStatus::Completed),
            Some("skipped") => Some(waw_contracts::session::PlanTodoStatus::Skipped),
            Some(_) => {
                return error_text("status must be pending, in_progress, completed or skipped")
            }
        };
        let stage = call.args.get("stage").and_then(|value| value.as_str());
        let stage = match stage {
            None => None,
            Some("locate") => Some(waw_contracts::session::PlanStage::Locate),
            Some("implement") => Some(waw_contracts::session::PlanStage::Implement),
            Some("verify") => Some(waw_contracts::session::PlanStage::Verify),
            Some(_) => return error_text("stage must be locate, implement or verify"),
        };
        if title.is_none() && status.is_none() && stage.is_none() {
            return error_text("provide title, status and/or stage");
        }
        let root = crate::plan::workspace_root(&self.settings).await;
        let Some(plan) = crate::plan::read_plan(&root, &call.context.session_id) else {
            return error_text("no active plan or todo");
        };
        let next = match crate::plan::update_todo(&plan, todo_id, title, status, stage) {
            Ok(next) => next,
            Err(message) => return error_text(&message),
        };
        let next = crate::plan::persist(&root, &call.context.session_id, &next);
        let mut body = crate::plan::summary(Some(&next));
        if let Some(object) = body.as_object_mut() {
            object.insert("ok".into(), serde_json::Value::Bool(true));
        }
        json_result(body, false)
    }

    async fn plan_delete_todo(&self, call: &ToolCall) -> CallToolResult {
        let Some(todo_id) = call.args.get("todoId").and_then(|value| value.as_str()) else {
            return error_text("todoId must be a string");
        };
        let root = crate::plan::workspace_root(&self.settings).await;
        let Some(plan) = crate::plan::read_plan(&root, &call.context.session_id) else {
            return error_text("no active plan or todo");
        };
        let next = match crate::plan::delete_todo(&plan, todo_id) {
            Ok(next) => next,
            Err(message) => return error_text(&message),
        };
        let next = crate::plan::persist(&root, &call.context.session_id, &next);
        let mut body = crate::plan::summary(Some(&next));
        if let Some(object) = body.as_object_mut() {
            object.insert("ok".into(), serde_json::Value::Bool(true));
        }
        json_result(body, false)
    }

    async fn plan_update_status(&self, call: &ToolCall) -> CallToolResult {
        let status = call.args.get("status").and_then(|value| value.as_str());
        let status = match status {
            Some("done") => waw_contracts::session::SessionPlanStatus::Done,
            Some("active") => waw_contracts::session::SessionPlanStatus::Active,
            _ => return error_text("status must be \"done\" or \"active\""),
        };
        let root = crate::plan::workspace_root(&self.settings).await;
        let Some(plan) = crate::plan::read_plan(&root, &call.context.session_id) else {
            return error_text("no active plan");
        };
        if status == waw_contracts::session::SessionPlanStatus::Done {
            let open: Vec<&waw_contracts::session::PlanTodoItem> =
                crate::plan::open_must_todos(&plan);
            if !open.is_empty() {
                let body = serde_json::json!({
                    "error": format!(
                        "{} must-complete todo(s) are still open; close or skip them before ending the plan",
                        open.len()
                    ),
                    "openTodos": open
                        .iter()
                        .map(|todo| serde_json::json!({
                            "id": todo.id,
                            "title": todo.title,
                            "status": todo.status,
                        }))
                        .collect::<Vec<_>>(),
                });
                return json_result(body, true);
            }
        }
        let next = crate::plan::set_status(&plan, status);
        let next = crate::plan::persist(&root, &call.context.session_id, &next);
        let mut body = crate::plan::summary(Some(&next));
        if let Some(object) = body.as_object_mut() {
            object.insert("ok".into(), serde_json::Value::Bool(true));
            object.insert(
                "ended".into(),
                serde_json::Value::Bool(status == waw_contracts::session::SessionPlanStatus::Done),
            );
        }
        json_result(body, false)
    }

    async fn plan_clear(&self, call: &ToolCall) -> CallToolResult {
        let root = crate::plan::workspace_root(&self.settings).await;
        if let Some(plan) = crate::plan::read_plan(&root, &call.context.session_id) {
            crate::plan::clear_plan(&root, &call.context.session_id, &plan);
        }
        json_result(
            serde_json::json!({ "ok": true, "plan": null, "cleared": true }),
            false,
        )
    }

    async fn shell_exec(
        &self,
        call: &ToolCall,
        cancel: Cancellation,
    ) -> Result<CallToolResult, ToolError> {
        let command = call
            .args
            .get("command")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim();
        if command.is_empty() {
            return Ok(error_text("command is required"));
        }
        let policy = self.shell_policy().await;
        if let Err(block) =
            crate::shell_policy::evaluate(command, &policy.blacklist, &policy.whitelist)
        {
            return Ok(error_text(&block.reason));
        }
        let mut cwd = self
            .resolve_cwd(call, policy.allow_custom_cwd)
            .await
            .unwrap_or_else(|| policy.workspace_root.clone());
        if !std::path::Path::new(&cwd).is_dir() {
            cwd = std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_else(|_| ".".into());
        }
        let timeout_ms = call
            .args
            .get("timeoutMs")
            .and_then(|value| value.as_u64())
            .unwrap_or(30_000)
            .clamp(1, 600_000);
        run_shell(command, &cwd, timeout_ms, cancel).await
    }

    async fn shell_policy(&self) -> ShellPolicy {
        let row = self.settings.get_global().await.ok().flatten();
        let mut policy = ShellPolicy {
            blacklist: crate::shell_policy::DEFAULT_BLACKLIST
                .iter()
                .map(|rule| (*rule).to_owned())
                .collect(),
            whitelist: Vec::new(),
            allow_custom_cwd: false,
            workspace_root: std::env::current_dir()
                .map(|path| path.to_string_lossy().into_owned())
                .unwrap_or_else(|_| ".".into()),
        };
        let Some(row) = row else {
            return policy;
        };
        if !row.workspace_root.trim().is_empty() {
            policy.workspace_root = row.workspace_root;
        }
        if let Some(shell) = row.shell_policy.get("shell").or(Some(&row.shell_policy)) {
            if let Some(blacklist) = shell.get("blacklist").and_then(|value| value.as_array()) {
                let rules: Vec<String> = blacklist
                    .iter()
                    .filter_map(|value| value.as_str())
                    .map(|rule| rule.trim().to_owned())
                    .filter(|rule| !rule.is_empty())
                    .collect();
                if !rules.is_empty() {
                    policy.blacklist = rules;
                }
            }
            if let Some(whitelist) = shell.get("whitelist").and_then(|value| value.as_array()) {
                policy.whitelist = whitelist
                    .iter()
                    .filter_map(|value| value.as_str())
                    .map(|rule| rule.trim().to_owned())
                    .collect();
            }
            if let Some(allow) = shell
                .get("allowCustomCwd")
                .and_then(|value| value.as_bool())
            {
                policy.allow_custom_cwd = allow;
            }
        }
        policy
    }

    async fn resolve_cwd(&self, call: &ToolCall, allow_custom_cwd: bool) -> Option<String> {
        let root = call
            .context
            .primary_root
            .clone()
            .or_else(|| std::env::current_dir().ok()?.to_str().map(str::to_owned))?;
        let requested = call.args.get("cwd").and_then(|value| value.as_str());
        let requested = if allow_custom_cwd { requested } else { None };
        let Some(requested) = requested.filter(|value| !value.trim().is_empty()) else {
            return Some(root);
        };
        let requested = std::path::Path::new(requested);
        let candidate = if requested.is_absolute() {
            requested.to_path_buf()
        } else {
            std::path::Path::new(&root).join(requested)
        };
        let candidate = tokio::fs::canonicalize(candidate).await.ok()?;
        let mut allowed = false;
        for path in std::iter::once(root.clone()).chain(call.context.writable_roots.iter().cloned())
        {
            if let Ok(path) = tokio::fs::canonicalize(path).await {
                if candidate.starts_with(path) {
                    allowed = true;
                    break;
                }
            }
        }
        allowed.then(|| candidate.to_string_lossy().into_owned())
    }
}

struct ShellPolicy {
    blacklist: Vec<String>,
    whitelist: Vec<String>,
    allow_custom_cwd: bool,
    workspace_root: String,
}

async fn run_shell(
    command: &str,
    cwd: &str,
    timeout_ms: u64,
    cancel: Cancellation,
) -> Result<CallToolResult, ToolError> {
    const OUTPUT_LIMIT: usize = 1024 * 1024;
    let mut child = tokio::process::Command::new("sh")
        .arg("-c")
        .arg(command)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| ToolError::new(format!("command exec failed: {error}")))?;
    let mut stdout = child.stdout.take().expect("piped stdout");
    let mut stderr = child.stderr.take().expect("piped stderr");
    let stdout_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        let _ = (&mut stdout)
            .take(OUTPUT_LIMIT as u64 + 1)
            .read_to_end(&mut buffer)
            .await;
        buffer
    });
    let stderr_task = tokio::spawn(async move {
        let mut buffer = Vec::new();
        let _ = (&mut stderr)
            .take(OUTPUT_LIMIT as u64 + 1)
            .read_to_end(&mut buffer)
            .await;
        buffer
    });
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let mut cancelled = false;
    let status = loop {
        if cancel.is_cancelled() {
            cancelled = true;
            let _ = child.kill().await;
            break None;
        }
        if tokio::time::Instant::now() >= deadline {
            timed_out = true;
            let _ = child.kill().await;
            break None;
        }
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => tokio::time::sleep(Duration::from_millis(25)).await,
            Err(error) => {
                let _ = child.kill().await;
                return Err(ToolError::new(format!("command exec failed: {error}")));
            }
        }
    };
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();
    if cancelled {
        return Ok(error_text("command interrupted"));
    }
    let truncated = stdout.len() > OUTPUT_LIMIT || stderr.len() > OUTPUT_LIMIT;
    let stdout = String::from_utf8_lossy(&stdout[..stdout.len().min(OUTPUT_LIMIT)]).into_owned();
    let stderr = String::from_utf8_lossy(&stderr[..stderr.len().min(OUTPUT_LIMIT)]).into_owned();
    let exit_code = status.and_then(|status| status.code());
    let payload = serde_json::json!({
        "exitCode": exit_code,
        "timedOut": timed_out,
        "truncated": truncated,
        "cwd": cwd,
        "stdout": stdout,
        "stderr": stderr,
    });
    Ok(CallToolResult {
        content: vec![ToolContent::Text {
            text: serde_json::to_string_pretty(&payload).unwrap_or_default(),
        }],
        is_error: (timed_out || exit_code.unwrap_or(0) != 0).then_some(true),
        hooks: None,
    })
}

impl ToolExecutor for HostTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        (*self.definitions).clone()
    }

    fn call(
        &self,
        call: ToolCall,
        cancel: Cancellation,
    ) -> BoxFuture<'static, Result<CallToolResult, ToolError>> {
        if call.tool == "session::set_title" {
            let tools = self.clone();
            return Box::pin(async move { tools.set_session_title(&call).await });
        }
        if call.tool == "shell::exec" {
            let tools = self.clone();
            return Box::pin(async move { tools.shell_exec(&call, cancel).await });
        }
        if call.tool == "llm::list_models" {
            let tools = self.clone();
            return Box::pin(async move { tools.list_models().await });
        }
        if call.tool == "tool::search" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.search_tools(&call)) });
        }
        if call.tool == "tool::load" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.load_tools(&call)) });
        }
        if call.tool == "session::search_context" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.search_context(&call).await) });
        }
        if call.tool == "cmd::plan::get" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.plan_get(&call).await) });
        }
        if call.tool == "cmd::plan::update_todo" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.plan_update_todo(&call).await) });
        }
        if call.tool == "cmd::plan::delete_todo" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.plan_delete_todo(&call).await) });
        }
        if call.tool == "cmd::plan::update" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.plan_update_status(&call).await) });
        }
        if call.tool == "cmd::plan::clear" {
            let tools = self.clone();
            return Box::pin(async move { Ok(tools.plan_clear(&call).await) });
        }
        self.inner.call(call, cancel)
    }
}

fn normalize_title(raw: &str) -> Result<String, &'static str> {
    let title = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.is_empty() {
        return Err("title must not be empty");
    }
    if title == DEFAULT_SESSION_TITLE {
        return Err("title must not be the default placeholder");
    }
    Ok(title.chars().take(SESSION_TITLE_MAX_LEN).collect())
}

fn error_text(message: &str) -> CallToolResult {
    CallToolResult {
        content: vec![ToolContent::Text {
            text: message.to_owned(),
        }],
        is_error: Some(true),
        hooks: None,
    }
}

fn json_result(value: serde_json::Value, is_error: bool) -> CallToolResult {
    CallToolResult {
        content: vec![ToolContent::Text {
            text: serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string()),
        }],
        is_error: is_error.then_some(true),
        hooks: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_normalization_matches_node() {
        assert_eq!(
            normalize_title("  hello   world "),
            Ok("hello world".to_owned())
        );
        assert_eq!(normalize_title(""), Err("title must not be empty"));
        assert_eq!(
            normalize_title("新会话"),
            Err("title must not be the default placeholder")
        );
        assert_eq!(normalize_title(&"字".repeat(50)), Ok("字".repeat(40)));
    }
}
