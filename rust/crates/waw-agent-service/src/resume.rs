//! `resume`: re-enter a run from its session checkpoint.
//!
//! Mirrors `handleResume` in `api/agent-gateway-resume.ts`:
//!
//! - `awaiting_hitl`: re-send the checkpoint's HITL prompt, wait for the
//!   answer, append it as the pending tool result, then continue the run with
//!   the checkpoint's `requestId`.
//! - `interrupted`: reattach the partial assistant text, append the system
//!   continuation hint, then continue with the checkpoint's `requestId`.
//!
//! The HITL wait is gateway-owned (Node `AgentGateway.pendingHtl`): the run is
//! not live yet, so `RunRegistry` has no entry to answer. Unlike Node, a
//! disconnect or `interrupt` wakes the waiter instead of leaking the promise;
//! an empty answer keeps the checkpoint for the next resume.

use std::sync::Arc;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

use waw_agent::{EventSink, SESSION_BINDING_CALL_ID, SESSION_BINDING_TOOL};
use waw_contracts::{
    AgentStreamEvent as Event, LlmMessage, LlmReasoningEffort, LlmUserContent, PendingHitl,
    SessionMessageRole,
};
use waw_db::repos::sessions::{SessionMetaPatch, SessionRow};

use crate::agent::AgentRuntime;
use crate::api::AuthenticatedUser;
use crate::llm::{resolve_reasoning_effort, resolve_run_model_ref, RunModelRef};
use crate::run_entry::spawn_session_run;
use crate::ws::string_field;

/// One gateway-owned HITL wait created by `resume`.
pub struct PendingResumeHitl {
    pub user_id: String,
    pub request_id: String,
    sender: oneshot::Sender<String>,
}

/// Outcome of routing a `hitl_response` to a resume wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RespondOutcome {
    Delivered,
    Forbidden,
    NotFound,
}

/// Deliver a HITL answer to the resume waiter that owns `call_id`.
pub(crate) fn respond(
    runtime: &AgentRuntime,
    user_id: &str,
    call_id: &str,
    response: String,
) -> RespondOutcome {
    let entry = {
        let mut waits = runtime
            .resume_hitl
            .lock()
            .expect("resume hitl registry poisoned");
        match waits.get(call_id) {
            None => return RespondOutcome::NotFound,
            Some(entry) if entry.user_id != user_id => return RespondOutcome::Forbidden,
            Some(_) => waits.remove(call_id).expect("resume hitl entry"),
        }
    };
    let _ = entry.sender.send(response);
    RespondOutcome::Delivered
}

/// Wake every resume wait owned by `user_id` for `request_id` with an empty
/// answer, which makes the waiter keep its checkpoint untouched.
pub(crate) fn abort(runtime: &AgentRuntime, user_id: &str, request_id: &str) -> bool {
    let call_ids = {
        let waits = runtime
            .resume_hitl
            .lock()
            .expect("resume hitl registry poisoned");
        waits
            .iter()
            .filter(|(_, entry)| entry.user_id == user_id && entry.request_id == request_id)
            .map(|(call_id, _)| call_id.clone())
            .collect::<Vec<_>>()
    };
    if call_ids.is_empty() {
        return false;
    }
    let mut waits = runtime
        .resume_hitl
        .lock()
        .expect("resume hitl registry poisoned");
    for call_id in call_ids {
        if let Some(entry) = waits.remove(&call_id) {
            let _ = entry.sender.send(String::new());
        }
    }
    true
}

/// The subset of the stored checkpoint `resume` needs. The column holds the
/// same JSON object Node wrote; unknown fields are ignored.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResumeCheckpoint {
    request_id: String,
    status: String,
    #[serde(default)]
    messages: Vec<LlmMessage>,
    #[serde(default)]
    partial_assistant_text: Option<String>,
    #[serde(default)]
    pending_hitl: Option<PendingHitl>,
}

fn emit_error(
    sink: &Arc<dyn EventSink>,
    message: impl Into<String>,
    request_id: impl Into<String>,
) {
    sink.emit(Event::Error {
        message: message.into(),
        request_id: request_id.into(),
    });
}

fn effort_wire(effort: LlmReasoningEffort) -> String {
    serde_json::to_value(effort)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "off".to_owned())
}

/// Handle one `resume` frame.
pub(crate) async fn handle_resume(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let session_id = string_field(data, "sessionId");
    let request_id_hint = string_field(data, "requestId");
    let session = match runtime.session_repo.get(&user.sub, &session_id).await {
        Ok(Some(session)) => session,
        Ok(None) => {
            emit_error(sink, "session not found", request_id_hint);
            return;
        }
        Err(error) => {
            emit_error(
                sink,
                format!("session lookup failed: {error}"),
                request_id_hint,
            );
            return;
        }
    };
    // Node reads the checkpoint without hydrating; hydrating first only makes
    // checkpoints written before a restart reachable (same data, wider window).
    let _ = runtime.memory.hydrate(&session.id, &user.sub).await;
    let checkpoint = runtime
        .memory
        .get_checkpoint(&session.id, &user.sub)
        .and_then(|value| serde_json::from_value::<ResumeCheckpoint>(value).ok());
    let Some(checkpoint) = checkpoint else {
        emit_error(sink, "no resumable checkpoint", request_id_hint);
        return;
    };
    if !request_id_hint.is_empty() && checkpoint.request_id != request_id_hint {
        emit_error(sink, "no resumable checkpoint", request_id_hint);
        return;
    }

    let requested_model = data.get("modelId").and_then(Value::as_str);
    let resolved = match resolve_run_model_ref(
        &runtime.llm_hub,
        requested_model,
        session.active_model_id.as_deref(),
    )
    .await
    {
        Ok(resolved) => resolved,
        Err(error) => {
            emit_error(
                sink,
                format!("llm hub lookup failed: {error}"),
                request_id_hint,
            );
            return;
        }
    };
    let hub_model = match resolved {
        RunModelRef::Found(model) => model,
        RunModelRef::MissingRequested(model) => {
            emit_error(
                sink,
                format!("模型不存在：{model}。请在模型选择器中重新选择。"),
                request_id_hint,
            );
            return;
        }
        RunModelRef::StaleSessionModel { hub, stale } => {
            tracing::warn!(
                session_id = %session.id,
                stale_model_id = %stale,
                fallback_model_id = ?hub,
                "session-bound model no longer exists; falling back to hub active model"
            );
            hub
        }
    };
    let run_override = data
        .get("reasoningEffort")
        .and_then(Value::as_str)
        .and_then(LlmReasoningEffort::from_wire);
    let effort = resolve_reasoning_effort(
        &runtime.llm_hub,
        hub_model.as_deref(),
        session.reasoning_effort.as_deref(),
        run_override,
    )
    .await;
    // Node persists the resolved model/reasoning on the session here
    // (`persistMeta: true`) before the checkpoint branch.
    if let Some(model) = hub_model.as_deref() {
        let _ = runtime
            .session_repo
            .update_meta(
                &user.sub,
                &session.id,
                SessionMetaPatch {
                    active_model_id: Some(Some(model.to_owned())),
                    reasoning_effort: Some(Some(effort_wire(effort))),
                    git_branch: None,
                    git_remote: None,
                    bound_workflow_template_id: None,
                    remote_target_id: None,
                    workspace_id: None,
                },
            )
            .await;
    }

    let status = checkpoint.status.clone();
    match status.as_str() {
        "awaiting_hitl" => match checkpoint.pending_hitl.clone() {
            Some(pending) => {
                resume_awaiting_hitl(
                    runtime, user, sink, session, checkpoint, pending, hub_model, effort,
                )
                .await;
            }
            None => emit_error(
                sink,
                format!("checkpoint status not resumable: {}", checkpoint.status),
                checkpoint.request_id,
            ),
        },
        "interrupted" => {
            resume_interrupted(runtime, user, sink, session, checkpoint, hub_model, effort).await;
        }
        status => emit_error(
            sink,
            format!("checkpoint status not resumable: {status}"),
            checkpoint.request_id,
        ),
    }
}

#[allow(clippy::too_many_arguments)]
async fn resume_awaiting_hitl(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    session: SessionRow,
    checkpoint: ResumeCheckpoint,
    pending: PendingHitl,
    hub_model: Option<String>,
    effort: LlmReasoningEffort,
) {
    let request_id = checkpoint.request_id;
    let call_id = pending.call_id.clone();
    let (sender, receiver) = oneshot::channel();
    runtime
        .resume_hitl
        .lock()
        .expect("resume hitl registry poisoned")
        .insert(
            call_id.clone(),
            PendingResumeHitl {
                user_id: user.sub.clone(),
                request_id: request_id.clone(),
                sender,
            },
        );
    sink.emit(Event::ToolCall {
        tool: SESSION_BINDING_TOOL.to_owned(),
        args: json!({
            "sessionId": session.id,
            "requestId": request_id,
            "resumable": true,
        }),
        call_id: SESSION_BINDING_CALL_ID.to_owned(),
        request_id: request_id.clone(),
    });
    sink.emit(Event::HumanInTheLoop {
        prompt: pending.prompt,
        call_id: call_id.clone(),
        request_id: request_id.clone(),
        session_id: Some(session.id.clone()),
        kind: pending.kind,
        options: None,
        present: pending.present,
        shell: pending.shell,
        workspace: pending.workspace,
        plan: pending.plan,
    });
    let response = receiver.await.unwrap_or_default();
    if response.is_empty() {
        // Disconnected or interrupted again: keep the awaiting_hitl checkpoint.
        return;
    }
    sink.emit(Event::HitlResolved {
        call_id: call_id.clone(),
        session_id: session.id.clone(),
        request_id: Some(request_id.clone()),
    });
    let mut messages = checkpoint.messages;
    messages.push(LlmMessage::Tool {
        tool_call_id: call_id,
        content: response.clone(),
    });
    runtime.memory.append_ui_message(
        &session.id,
        &user.sub,
        SessionMessageRole::Assistant,
        format!("→ {response}"),
        None,
        None,
    );
    runtime.memory.clear_checkpoint(&session.id, &user.sub);
    // Freeze the resumed transcript so the store's incremental UI append sees
    // no new user/assistant messages (Node appends only the lines above).
    runtime
        .memory
        .set_llm_messages(&session.id, &user.sub, messages.clone());
    spawn_session_run(
        runtime,
        user,
        sink,
        session,
        request_id,
        String::new(),
        messages,
        hub_model,
        Some(effort),
    )
    .await;
}

async fn resume_interrupted(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    session: SessionRow,
    checkpoint: ResumeCheckpoint,
    hub_model: Option<String>,
    effort: LlmReasoningEffort,
) {
    let request_id = checkpoint.request_id;
    let mut messages = checkpoint.messages;
    if let Some(partial) = checkpoint
        .partial_assistant_text
        .filter(|text| !text.is_empty())
    {
        messages.push(LlmMessage::Assistant {
            content: Some(partial.clone()),
            tool_calls: None,
        });
        runtime.memory.append_ui_message(
            &session.id,
            &user.sub,
            SessionMessageRole::Assistant,
            format!("{partial}\n[已中断，续跑中…]"),
            None,
            None,
        );
    }
    runtime.memory.clear_checkpoint(&session.id, &user.sub);
    const CONTINUE_HINT: &str = "[系统] 上次生成被中断，请基于已有上下文继续完成回答。";
    messages.push(LlmMessage::User {
        content: LlmUserContent::Text(CONTINUE_HINT.to_owned()),
    });
    runtime.memory.append_ui_message(
        &session.id,
        &user.sub,
        SessionMessageRole::System,
        CONTINUE_HINT,
        None,
        None,
    );
    runtime
        .memory
        .set_llm_messages(&session.id, &user.sub, messages.clone());
    spawn_session_run(
        runtime,
        user,
        sink,
        session,
        request_id,
        String::new(),
        messages,
        hub_model,
        Some(effort),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkpoint_rail_reads_node_field_names() {
        let value = json!({
            "requestId": "req-1",
            "sessionId": "s1",
            "userId": "u1",
            "status": "interrupted",
            "messages": [
                {"role": "user", "content": "hi"},
                {"role": "assistant", "content": "half"}
            ],
            "partialAssistantText": "half",
            "updatedAt": "2026-12-13T00:00:00.000Z"
        });
        let checkpoint: ResumeCheckpoint = serde_json::from_value(value).expect("checkpoint");
        assert_eq!(checkpoint.request_id, "req-1");
        assert_eq!(checkpoint.status, "interrupted");
        assert_eq!(checkpoint.messages.len(), 2);
        assert_eq!(checkpoint.partial_assistant_text.as_deref(), Some("half"));
        assert!(checkpoint.pending_hitl.is_none());
    }

    #[test]
    fn checkpoint_rail_reads_a_pending_hitl() {
        let value = json!({
            "requestId": "req-2",
            "status": "awaiting_hitl",
            "messages": [],
            "pendingHitl": {
                "callId": "c1",
                "prompt": "run it?",
                "kind": "shell_approval"
            },
            "updatedAt": "2026-12-13T00:00:00.000Z"
        });
        let checkpoint: ResumeCheckpoint = serde_json::from_value(value).expect("checkpoint");
        let pending = checkpoint.pending_hitl.expect("pending hitl");
        assert_eq!(pending.call_id, "c1");
        assert_eq!(pending.prompt, "run it?");
    }

    #[test]
    fn effort_serializes_the_way_node_stores_it() {
        assert_eq!(effort_wire(LlmReasoningEffort::Off), "off");
        assert_eq!(effort_wire(LlmReasoningEffort::XHigh), "xhigh");
        assert_eq!(effort_wire(LlmReasoningEffort::Max), "max");
    }
}
