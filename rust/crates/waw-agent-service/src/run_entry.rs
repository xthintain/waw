//! The `run` entry and the shared run launch path.
//!
//! Node's `executeRun` accepts either `history` + `input` or `resumeMessages`.
//! Here both shapes arrive as `history` plus an optional non-empty `input`, so
//! the plain `run` frame and the `resume` frame share one launcher.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use serde_json::Value;
use uuid::Uuid;

use waw_agent::{action_queue::ActionQueue, execute_run, EventSink, RetryPolicy, RunRequest};
use waw_contracts::{AgentStreamEvent as Event, LlmMessage, LlmReasoningEffort};
use waw_db::repos::sessions::{CreateSessionInput, SessionRow};
use waw_db::repos::workspace::CreateWorkspaceProject;

use crate::agent::AgentRuntime;
use crate::api::AuthenticatedUser;
use crate::ws::{reasoning, string_field};

/// Handle one `run` frame: resolve/create the session, then launch.
pub(crate) async fn start_run(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let mut session_id = string_field(data, "sessionId");
    let input = string_field(data, "input");
    if session_id.is_empty() {
        sink.emit(Event::Error {
            message: "run requires sessionId".to_owned(),
            request_id: Uuid::new_v4().to_string(),
        });
        return;
    }
    let session = match runtime.session_repo.get(&user.sub, &session_id).await {
        Ok(Some(session)) => session,
        Ok(None) => {
            let workspace_id = default_workspace_id(runtime, &user.sub).await;
            match runtime
                .session_repo
                .create(CreateSessionInput {
                    user_id: user.sub.clone(),
                    title: Some("新会话".to_owned()),
                    git_branch: None,
                    git_remote: None,
                    workspace_id,
                })
                .await
            {
                Ok(session) => {
                    session_id = session.id.clone();
                    session
                }
                Err(error) => {
                    sink.emit(Event::Error {
                        message: format!("session create failed: {error}"),
                        request_id: Uuid::new_v4().to_string(),
                    });
                    return;
                }
            }
        }
        Err(error) => {
            sink.emit(Event::Error {
                message: format!("session lookup failed: {error}"),
                request_id: Uuid::new_v4().to_string(),
            });
            return;
        }
    };
    let request_id = Uuid::new_v4().to_string();
    // Hydrate failure degrades to the L1 snapshot, like the Node adapter.
    let _ = runtime.memory.hydrate(&session_id, &user.sub).await;
    let history = runtime.memory.get_llm_messages(&session_id, &user.sub);
    let model = data
        .get("modelId")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| session.active_model_id.clone());
    spawn_session_run(
        runtime,
        user,
        sink,
        session,
        request_id,
        input,
        history,
        model,
        reasoning(data),
    )
    .await;
}

/// Register the action queue, freeze the per-run context, and spawn
/// `execute_run`. Shared by `run` and `resume`; the caller owns every memory
/// mutation that must happen before the loop starts.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn spawn_session_run(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    session: SessionRow,
    request_id: String,
    input: String,
    history: Vec<LlmMessage>,
    model: Option<String>,
    reasoning_effort: Option<LlmReasoningEffort>,
) {
    let action_queue = Arc::new(ActionQueue::new());
    let queue_key = format!("{}:{}", user.sub, session.id);
    runtime
        .queues
        .lock()
        .expect("queue registry poisoned")
        .insert(queue_key.clone(), Arc::clone(&action_queue));
    let roots = runtime
        .workspace
        .resolve(user.sub.clone(), session.id.clone())
        .await
        .unwrap_or(waw_agent::ExecutionRoots {
            primary_root: None,
            writable_roots: Vec::new(),
            remote_target_id: None,
            remote_workspace_root: None,
        });
    let allow_custom_cwd = runtime
        .settings
        .get_global()
        .await
        .ok()
        .flatten()
        .and_then(|settings| {
            settings
                .shell_policy
                .get("allowCustomCwd")
                .and_then(Value::as_bool)
        })
        .unwrap_or(false);
    let system_prompt = crate::prompts::build_system_prompt(
        &runtime.definitions,
        Some(session.title.as_str()),
        roots.primary_root.as_deref(),
        &roots.writable_roots,
        allow_custom_cwd,
        false,
    );
    let (limit_tokens, threshold_tokens) = context_limits(runtime, model.as_deref()).await;
    let used_tokens = estimate_messages(&history, &input);
    let context_sink: Arc<dyn EventSink> = Arc::new(ContextSink::new(
        Arc::clone(sink),
        request_id.clone(),
        session.id.clone(),
        used_tokens,
        limit_tokens,
        threshold_tokens,
    ));
    let request = RunRequest {
        request_id,
        user_id: user.sub.clone(),
        session_id: session.id.clone(),
        input,
        history,
        model,
        reasoning_effort,
        system_prompt: Some(system_prompt),
        limit_tokens: Some(limit_tokens),
        threshold_tokens: Some(threshold_tokens),
        compaction: Some(crate::prompts::build_compaction_options(
            &runtime.definitions,
            roots.primary_root.as_deref(),
        )),
        action_queue: Some(Arc::clone(&action_queue)),
        retry: RetryPolicy::default(),
        delivery: Some(context_sink),
    };
    let registry = Arc::clone(&runtime.registry);
    let ports = runtime.ports();
    let queues = Arc::clone(&runtime.queues);
    tokio::spawn(async move {
        let _ = execute_run(registry, ports, request).await;
        let mut queues = queues.lock().expect("queue registry poisoned");
        if let Some(existing) = queues.get(&queue_key) {
            if Arc::ptr_eq(existing, &action_queue) {
                queues.remove(&queue_key);
            }
        }
    });
}

async fn context_limits(runtime: &Arc<AgentRuntime>, model_id: Option<&str>) -> (u64, u64) {
    let resolved = match model_id {
        Some(id) => Some(id.to_owned()),
        None => runtime
            .llm_hub
            .settings()
            .await
            .ok()
            .and_then(|settings| settings.active_model_id),
    };
    if let Some(id) = resolved {
        if let Ok(Some(model)) = runtime.llm_hub.find_model(&id).await {
            return (
                model.context_tokens.max(0) as u64,
                model.compress_threshold_tokens.max(0) as u64,
            );
        }
    }
    (128_000, 600)
}

async fn default_workspace_id(runtime: &Arc<AgentRuntime>, user_id: &str) -> Option<String> {
    if std::env::var("WAW_MULTI_WORKSPACE").as_deref() == Ok("0") {
        return None;
    }
    let rows = runtime.projects.list(user_id, false).await.ok()?;
    if let Some(project) = rows
        .iter()
        .find(|project| project.name == "默认工作区")
        .or_else(|| rows.first())
    {
        return Some(project.id.clone());
    }
    let root = runtime
        .settings
        .get_global()
        .await
        .ok()
        .flatten()
        .map(|row| row.workspace_root)
        .filter(|root| !root.trim().is_empty())
        .or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|path| path.display().to_string())
        })?;
    runtime
        .projects
        .create(CreateWorkspaceProject {
            user_id: user_id.to_owned(),
            name: "默认工作区".to_owned(),
            primary_root: root.trim().to_owned(),
            extra_roots: Vec::new(),
            remote_target_id: None,
        })
        .await
        .ok()
        .map(|project| project.id)
}

/// Wraps the socket sink and emits Node's `context_stats` frames around a run.
///
/// Node emits one after `run_started`, one after the synthetic session binding
/// call, and one after the transcript updates on exit. The token counter uses
/// the same UTF-16/CJK estimator as the REST context endpoint.
struct ContextSink {
    inner: Arc<dyn EventSink>,
    request_id: String,
    session_id: String,
    used: AtomicU64,
    limit: u64,
    threshold: u64,
    assistant_stats: AtomicBool,
}

impl ContextSink {
    fn new(
        inner: Arc<dyn EventSink>,
        request_id: String,
        session_id: String,
        used: u64,
        limit: u64,
        threshold: u64,
    ) -> Self {
        Self {
            inner,
            request_id,
            session_id,
            used: AtomicU64::new(used),
            limit,
            threshold,
            assistant_stats: AtomicBool::new(false),
        }
    }

    fn emit_stats(&self, compressed: bool) {
        self.inner.emit(Event::ContextStats {
            request_id: self.request_id.clone(),
            session_id: self.session_id.clone(),
            used_tokens: self.used.load(Ordering::Relaxed),
            limit_tokens: self.limit,
            threshold_tokens: self.threshold,
            compressed,
            compressing: None,
            blocking: None,
            reason: None,
        });
    }
}

impl EventSink for ContextSink {
    fn emit(&self, event: Event) {
        match &event {
            Event::RunStarted { .. } => {
                self.inner.emit(event);
                self.emit_stats(false);
            }
            Event::ToolCall {
                tool,
                args,
                call_id,
                ..
            } => {
                let delta = if tool == "session" {
                    0
                } else {
                    estimate_tool_call(call_id, tool, args)
                };
                self.inner.emit(event);
                self.used.fetch_add(delta, Ordering::Relaxed);
                self.emit_stats(false);
            }
            Event::ToolResult { result, .. } => {
                let delta = estimate_text_tokens(
                    &serde_json::to_string(&result.content).unwrap_or_default(),
                );
                self.inner.emit(event);
                self.used.fetch_add(delta, Ordering::Relaxed);
                self.emit_stats(false);
            }
            Event::Token { text, .. } => {
                let delta = estimate_text_tokens(text);
                self.used.fetch_add(delta, Ordering::Relaxed);
                let first = !self.assistant_stats.swap(true, Ordering::Relaxed);
                if first {
                    self.emit_stats(false);
                }
                self.inner.emit(event);
            }
            Event::Done { .. } | Event::Error { .. } => {
                if !self.assistant_stats.load(Ordering::Relaxed) {
                    self.emit_stats(false);
                }
                self.inner.emit(event);
            }
            _ => self.inner.emit(event),
        }
    }
}

fn estimate_tool_call(call_id: &str, tool: &str, args: &Value) -> u64 {
    let value = serde_json::json!([{
        "id": call_id,
        "type": "function",
        "function": {
            "name": tool,
            "arguments": args.to_string(),
        }
    }]);
    estimate_text_tokens(&value.to_string())
}

pub(crate) fn estimate_text_tokens(text: &str) -> u64 {
    let mut cjk = 0usize;
    let mut length = 0usize;
    for ch in text.chars() {
        length += ch.len_utf16();
        if is_cjk(ch) {
            cjk += 1;
        }
    }
    (cjk + length.saturating_sub(cjk).div_ceil(4)) as u64
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2FA1F
    )
}

pub(crate) fn estimate_messages(messages: &[LlmMessage], input: &str) -> u64 {
    use waw_contracts::llm::{LlmMessage, LlmUserContent, LlmUserContentPart};
    let mut total = estimate_text_tokens(input);
    for message in messages {
        match message {
            LlmMessage::User { content } => match content {
                LlmUserContent::Text(text) => total += estimate_text_tokens(text),
                LlmUserContent::Parts(parts) => {
                    for part in parts {
                        match part {
                            LlmUserContentPart::Text { text } => {
                                total += estimate_text_tokens(text);
                            }
                            LlmUserContentPart::ImageUrl { image_url } => {
                                let length = image_url.url.len().min(24_000);
                                total += (length.div_ceil(4)) as u64;
                            }
                        }
                    }
                }
            },
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                if let Some(text) = content {
                    total += estimate_text_tokens(text);
                }
                if let Some(calls) = tool_calls {
                    total +=
                        estimate_text_tokens(&serde_json::to_string(calls).unwrap_or_default());
                }
            }
            LlmMessage::Tool { content, .. } => total += estimate_text_tokens(content),
        }
    }
    total
}
