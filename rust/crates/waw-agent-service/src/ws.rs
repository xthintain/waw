//! `/agent` WebSocket transport.
//!
//! The browser sends `{"event":"agent","data":{...}}` frames. This module owns
//! authentication, the socket lifecycle, control dispatch (`run`, `sync`,
//! `interrupt`, `hitl_response`, `queue`), and the sinks; the run launcher is
//! `run_entry`, `history_load` is `history`, and `resume` is `resume`. The
//! model/tool loop itself is `waw_agent::execute_run`.
//!
//! A detached run keeps going after the socket closes: its sink writes into a
//! channel whose receiver is gone, and a reconnecting `sync` attaches a fresh
//! sink through `ActiveRunHandle::attach_and_snapshot`.

use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use uuid::Uuid;

use waw_agent::{ControlError, EventSink, ReserveOutcome, SyncSnapshot};
use waw_contracts::AgentStreamEvent as Event;
use waw_contracts::{AgentStreamEvent, CheckpointSummary, LlmReasoningEffort, SessionRuntimeMeta};

use crate::agent::{extra_roots, AgentRuntime};
use crate::api::{AgentServiceState, AuthenticatedUser};
use crate::run_entry::{estimate_messages, start_run};

#[derive(Debug, Deserialize)]
pub struct AuthQuery {
    token: Option<String>,
}

/// Public upgrade route; the access token travels in the query string because
/// browsers cannot attach an Authorization header to `new WebSocket()`.
pub async fn agent_socket(
    State(state): State<AgentServiceState>,
    Query(query): Query<AuthQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    let Some(token) = query.token.as_deref() else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let user = match state
        .jwt
        .verify(token, waw_auth::TokenType::Access, Utc::now().timestamp())
    {
        Ok(payload) => AuthenticatedUser {
            sub: payload.sub,
            email: payload.email,
        },
        Err(_) => return StatusCode::UNAUTHORIZED.into_response(),
    };
    let Some(runtime) = state.agent.clone() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.on_upgrade(move |socket| run_socket(socket, user, runtime))
}

struct ChannelSink {
    sender: UnboundedSender<String>,
}

impl EventSink for ChannelSink {
    fn emit(&self, event: AgentStreamEvent) {
        let _ = self.sender.send(serialize_event(&event));
    }
}

/// Holds events captured while `sync` is still building its snapshot, then
/// replays them after the `memory_sync` frame so reconnecting clients never see
/// run events before the snapshot they belong to.
struct BufferedSink {
    inner: Arc<dyn EventSink>,
    state: std::sync::Mutex<BufferedState>,
}

enum BufferedState {
    Buffering(Vec<AgentStreamEvent>),
    Open,
}

impl BufferedSink {
    fn new(inner: Arc<dyn EventSink>) -> Self {
        Self {
            inner,
            state: std::sync::Mutex::new(BufferedState::Buffering(Vec::new())),
        }
    }

    fn flush(&self) {
        let events = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            match std::mem::replace(&mut *state, BufferedState::Open) {
                BufferedState::Buffering(events) => events,
                BufferedState::Open => Vec::new(),
            }
        };
        for event in events {
            self.inner.emit(event);
        }
    }
}

impl EventSink for BufferedSink {
    fn emit(&self, event: AgentStreamEvent) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        match &mut *state {
            BufferedState::Buffering(events) => events.push(event),
            BufferedState::Open => {
                drop(state);
                self.inner.emit(event);
            }
        }
    }
}

/// Encode one event for the browser. `memory_sync` gets the explicit nulls the
/// web client expects (`goal` / `plan` / `activeRun`) even though the shared
/// TUI wire contract canonicalizes those optional fields to absent.
fn serialize_event(event: &AgentStreamEvent) -> String {
    let mut value = match serde_json::to_value(event) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    if let Value::Object(object) = &mut value {
        if object.get("type").and_then(Value::as_str) == Some("memory_sync") {
            for key in ["goal", "plan", "activeRun"] {
                object.entry(key.to_owned()).or_insert(Value::Null);
            }
        }
    }
    value.to_string()
}

async fn run_socket(socket: WebSocket, user: AuthenticatedUser, runtime: Arc<AgentRuntime>) {
    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = unbounded_channel::<String>();
    let sink: Arc<dyn EventSink> = Arc::new(ChannelSink { sender: tx });

    let writer = tokio::spawn(async move {
        while let Some(text) = rx.recv().await {
            if text.is_empty() {
                continue;
            }
            if sender.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(message)) = receiver.next().await {
        let Message::Text(text) = message else {
            continue;
        };
        handle_client_text(&runtime, &user, &sink, text.as_str()).await;
    }
    writer.abort();
}

async fn handle_client_text(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    text: &str,
) {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        sink.emit(Event::Notice {
            session_id: String::new(),
            request_id: None,
            message: "ignored malformed agent message".to_owned(),
        });
        return;
    };
    let data = value.get("data").cloned().unwrap_or(value);
    let kind = data.get("type").and_then(Value::as_str).unwrap_or_default();
    match kind {
        "run" => start_run(runtime, user, sink, &data).await,
        "sync" => sync_session(runtime, user, sink, &data).await,
        "interrupt" => interrupt_run(runtime, user, sink, &data),
        "hitl_response" => respond_hitl(runtime, user, sink, &data).await,
        "queue" => queue_input(runtime, user, sink, &data),
        "resume" => {
            // `resume` can wait for a HITL answer; run it off the socket read
            // loop so the `hitl_response` that answers it is still processed.
            let runtime = Arc::clone(runtime);
            let user = user.clone();
            let sink = Arc::clone(sink);
            let data = data.clone();
            tokio::spawn(async move {
                crate::resume::handle_resume(&runtime, &user, &sink, &data).await;
            });
        }
        "history_load" => crate::history::handle_history_load(runtime, user, sink, &data).await,
        "goal_control" | "plan_control" => {
            sink.emit(Event::Notice {
                session_id: string_field(&data, "sessionId"),
                request_id: None,
                message: format!("{kind} is not implemented by the Rust agent service yet"),
            });
        }
        _ => {}
    }
}

fn queue_input(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let session_id = string_field(data, "sessionId");
    let input = string_field(data, "input");
    let key = format!("{}:{}", user.sub, session_id);
    let queue = runtime
        .queues
        .lock()
        .expect("queue registry poisoned")
        .get(&key)
        .cloned();
    let Some(queue) = queue else {
        sink.emit(Event::Error {
            message: "当前无运行中的对话，请直接发送".to_owned(),
            request_id: String::new(),
        });
        return;
    };
    let attachments = data
        .get("attachments")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.get("filename")
                        .and_then(Value::as_str)
                        .or_else(|| item.get("name").and_then(Value::as_str))
                })
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let seq = queue.push_user(input.clone(), attachments);
    sink.emit(Event::Queued {
        session_id,
        seq,
        text: input,
    });
}

pub(crate) fn string_field(value: &Value, name: &str) -> String {
    value
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

pub(crate) fn reasoning(value: &Value) -> Option<LlmReasoningEffort> {
    value
        .get("reasoningEffort")
        .and_then(Value::as_str)
        .and_then(LlmReasoningEffort::from_wire)
}

async fn sync_session(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let session_id = string_field(data, "sessionId");
    let _ = runtime.memory.hydrate(&session_id, &user.sub).await;
    let attached = runtime
        .registry
        .active_run_for(&user.sub, &session_id)
        .map(|handle| {
            let buffer = Arc::new(BufferedSink::new(Arc::clone(sink)));
            let snapshot = handle.attach_and_snapshot(buffer.clone());
            (buffer, snapshot.active_run())
        });
    // Without a live run, close half-finished thinking/tool drafts before the
    // snapshot; otherwise a restart leaves them "still running" in the browser.
    if attached.is_none() {
        runtime
            .memory
            .finalize_stale_in_progress(&session_id, &user.sub);
    }
    let mut snapshot = runtime.memory.snapshot(&session_id, &user.sub);
    let plan_root = crate::plan::workspace_root(&runtime.settings).await;
    if let Some(plan) = crate::plan::read_plan(&plan_root, &session_id) {
        snapshot.plan = Some(plan);
    }
    let checkpoint = snapshot
        .checkpoint
        .clone()
        .and_then(|value| serde_json::from_value::<CheckpointSummary>(value).ok());
    let active_run = attached.as_ref().map(|(_, snapshot)| snapshot.clone());
    let session = runtime
        .session_repo
        .get(&user.sub, &session_id)
        .await
        .ok()
        .flatten();
    let session_meta = match session {
        Some(session) => Some(build_session_meta(runtime, session).await),
        None => None,
    };
    let window = crate::history::resolve_history_window_with(
        data.get("limit"),
        crate::history::DEFAULT_CHAT_HISTORY_WINDOW,
    );
    let (messages, has_more_older, total_count) =
        crate::history::slice_ui_messages_window(snapshot.ui_messages, window);
    sink.emit(Event::MemorySync {
        session_id: session_id.clone(),
        messages: crate::history::slim_ui_messages_for_wire(
            messages,
            crate::history::DEFAULT_CHAT_TOOL_RESULT_MAX_CHARS,
        ),
        checkpoint,
        session_meta,
        goal: snapshot.goal,
        plan: snapshot.plan,
        has_more_older: Some(has_more_older),
        total_count: Some(total_count as u64),
        active_run,
    });
    let _ = active_run;
    if let Some((buffer, _)) = attached {
        buffer.flush();
    }
}

async fn build_session_meta(
    runtime: &Arc<AgentRuntime>,
    session: waw_db::repos::sessions::SessionRow,
) -> SessionRuntimeMeta {
    let model_id = match session.active_model_id.clone() {
        Some(id) => Some(id),
        None => runtime
            .llm_hub
            .settings()
            .await
            .ok()
            .and_then(|settings| settings.active_model_id),
    };
    let model = match model_id.as_deref() {
        Some(id) => runtime.llm_hub.find_model(id).await.ok().flatten(),
        None => None,
    };
    let project = match session.workspace_id.as_deref() {
        Some(workspace_id) => runtime
            .projects
            .get(&session.user_id, workspace_id)
            .await
            .ok()
            .flatten(),
        None => None,
    };
    let history = runtime
        .memory
        .get_llm_messages(&session.id, &session.user_id);
    let used_tokens = estimate_messages(&history, "");
    let supported = model.as_ref().map(|model| {
        model
            .supported_reasoning_efforts
            .iter()
            .filter_map(|value| LlmReasoningEffort::from_wire(value))
            .collect::<Vec<_>>()
    });
    let default_effort = model
        .as_ref()
        .and_then(|model| LlmReasoningEffort::from_wire(&model.default_reasoning_effort));
    let effort = session
        .reasoning_effort
        .as_deref()
        .and_then(LlmReasoningEffort::from_wire)
        .or(default_effort)
        .or(Some(LlmReasoningEffort::Off));
    let active_model_id = model.as_ref().map(|model| model.id.clone()).or(model_id);
    let limit_tokens = model
        .as_ref()
        .map(|model| model.context_tokens.max(0) as u64);
    let threshold_tokens = model
        .as_ref()
        .map(|model| model.compress_threshold_tokens.max(0) as u64);
    let (primary_root, writable_roots) = match &project {
        Some(project) => {
            let mut roots = vec![project.primary_root.clone()];
            roots.extend(extra_roots(&project.extra_roots));
            (Some(project.primary_root.clone()), Some(roots))
        }
        None => (None, None),
    };
    SessionRuntimeMeta {
        active_model_id,
        reasoning_effort: effort,
        default_reasoning_effort: default_effort,
        supported_reasoning_efforts: supported,
        git_branch: session.git_branch,
        git_remote: session.git_remote,
        remote_target_id: session.remote_target_id,
        remote_label: None,
        remote_workspace_root: None,
        remote_status: None,
        workspace_id: session.workspace_id,
        workspace_name: project.map(|project| project.name),
        primary_root,
        writable_roots,
        used_tokens: Some(used_tokens),
        limit_tokens,
        threshold_tokens,
        compressed: Some(false),
        compressing: None,
    }
}

fn interrupt_run(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let request_id = string_field(data, "requestId");
    let error = match runtime.registry.interrupt(&user.sub, &request_id) {
        Ok(()) => return,
        Err(error) => error,
    };
    // A `resume` HITL wait has no live run; wake it so the checkpoint survives
    // instead of leaking the wait (Node leaves it pending forever).
    if error == ControlError::NotFound && crate::resume::abort(runtime, &user.sub, &request_id) {
        return;
    }
    sink.emit(Event::Notice {
        session_id: string_field(data, "sessionId"),
        request_id: Some(request_id),
        message: format!("interrupt ignored: {error:?}"),
    });
}

async fn respond_hitl(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let session_id = string_field(data, "sessionId");
    if let Some(handle) = runtime.registry.active_run_for(&user.sub, &session_id) {
        handle.attach_and_snapshot(Arc::clone(sink));
    }
    let call_id = string_field(data, "callId");
    let response = string_field(data, "response");
    let error = match runtime
        .registry
        .respond_hitl(&user.sub, &call_id, response.clone())
    {
        Ok(()) => return,
        Err(error) => error,
    };
    if error == ControlError::NotFound {
        match crate::resume::respond(runtime, &user.sub, &call_id, response) {
            // `handle_resume` broadcasts hitl_resolved and continues the run.
            crate::resume::RespondOutcome::Delivered => return,
            crate::resume::RespondOutcome::Forbidden => {
                sink.emit(Event::Notice {
                    session_id,
                    request_id: None,
                    message: "hitl response ignored: Forbidden".to_owned(),
                });
                return;
            }
            crate::resume::RespondOutcome::NotFound => {}
        }
    }
    sink.emit(Event::Notice {
        session_id,
        request_id: None,
        message: format!("hitl response ignored: {error:?}"),
    });
}

/// Reserve a run without executing it; used by adapter-level concurrency tests.
pub fn reserve_for_test(
    runtime: &AgentRuntime,
    user_id: &str,
    session_id: &str,
    delivery: Option<Arc<dyn EventSink>>,
) -> ReserveOutcome {
    runtime.registry.try_reserve(waw_agent::ReserveRequest {
        request_id: Uuid::new_v4().to_string(),
        user_id: user_id.to_owned(),
        session_id: session_id.to_owned(),
        started_at_ms: Utc::now().timestamp_millis() as u64,
        delivery,
    })
}

/// Exposed so API tests can build the exact wire shape without a socket.
pub fn sync_event_for(
    runtime: &AgentRuntime,
    user_id: &str,
    session_id: &str,
    sink: Arc<dyn EventSink>,
) -> Option<AgentStreamEvent> {
    let snapshot: SyncSnapshot = runtime
        .registry
        .active_run_for(user_id, session_id)?
        .attach_and_snapshot(sink);
    Some(Event::MemorySync {
        session_id: session_id.to_owned(),
        messages: Vec::new(),
        checkpoint: None,
        session_meta: None,
        goal: None,
        plan: None,
        has_more_older: None,
        total_count: None,
        active_run: Some(snapshot.active_run()),
    })
}

#[allow(dead_code)]
fn memory_sync_json(event: &AgentStreamEvent) -> Value {
    json!(event)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_and_reasoning_helpers_are_exact() {
        assert_eq!(
            reasoning(&json!({"reasoningEffort": "high"})),
            Some(LlmReasoningEffort::High)
        );
        assert_eq!(
            reasoning(&json!({"reasoningEffort": "ultra"})),
            Some(LlmReasoningEffort::Max)
        );
        assert_eq!(reasoning(&json!({})), None);
        assert_eq!(string_field(&json!({"sessionId": "s1"}), "sessionId"), "s1");
    }

    #[test]
    fn channel_sink_forwards_events() {
        let (tx, mut rx) = unbounded_channel();
        let sink = ChannelSink { sender: tx };
        sink.emit(Event::Done {
            request_id: "r1".into(),
            reason: None,
        });
        let text = rx.try_recv().expect("event");
        assert!(text.contains("\"type\":\"done\""));
    }

    #[test]
    fn memory_sync_serializes_explicit_nulls_for_the_browser() {
        let event = Event::MemorySync {
            session_id: "s1".into(),
            messages: Vec::new(),
            checkpoint: None,
            session_meta: None,
            goal: None,
            plan: None,
            has_more_older: Some(false),
            total_count: Some(0),
            active_run: None,
        };
        let value: Value = serde_json::from_str(&serialize_event(&event)).expect("json");
        assert_eq!(value.get("goal"), Some(&Value::Null));
        assert_eq!(value.get("plan"), Some(&Value::Null));
        assert_eq!(value.get("activeRun"), Some(&Value::Null));
    }
}
