//! Deterministic run loop.
//!
//! One `execute_run` owns one model/tool cycle: reserve the session (synchronous
//! CAS, before the first await), announce the run, stream model turns, execute
//! tools, block on HITL, retry retryable model failures with a retract, and
//! emit exactly one terminal outcome. All I/O goes through the ports in
//! [`crate::ports`]; this module has no transport, database, or provider code.
//!
//! Behavioral references (all Node sources, not copied):
//! - `services/agent-service/src/business/agent-gateway/run-loop.ts`
//! - `services/agent-service/src/agents/agent-runner.ts`
//! - `packages/llm-compat/src/retry.ts`
//!
//! Intentional gaps are listed in the crate root (in-run context compaction,
//! stream resume on truncated/paused/broken endings, plan/goal pursuit, and
//! executor-result-triggered approval HITL, which belongs to the host policy
//! layer).

mod turn;

use serde_json::{json, Value};
use std::sync::Arc;
use waw_contracts::{
    AgentStreamEvent, CallToolResult, ContextStatsReason, HitlKind, HitlOption, InterruptedReason,
    LlmFunctionCall, LlmMessage, LlmToolCall, LlmToolCallType, LlmUserContent, PendingHitl,
    RunOutcome as WireRunOutcome, ToolContent, SESSION_BINDING_CALL_ID, SESSION_BINDING_TOOL,
};

use crate::action_queue::{merged_user_prompt, ActionQueue, QUEUED_INPUT_PRIORITY_REMINDER};
use crate::active_run::{ActiveRunHandle, ReserveOutcome, ReserveRequest, RunGuard, RunRegistry};
use crate::compaction::{
    compress_context_if_needed, estimate_message_tokens, CompactionOptions, HARD_LIMIT_RATIO,
};
use crate::phase::RunPhase;
use crate::ports::{
    iso8601_ms, CheckpointStatus, ExecutionRoots, RunCheckpoint, RunPorts, ToolCall,
    ToolCallContext,
};

/// Frozen refusal text for a second concurrent run on one session.
pub const BUSY_SESSION_MESSAGE: &str = "该会话仍有后台运行中的任务，请等待结束或点中断后再发送";

/// Frozen refusal when a round produced no model items at all.
pub const EMPTY_STREAM_MESSAGE: &str =
    "LLM returned an empty stream (no tokens). The provider may have sent an in-band SSE error.";

/// Frozen refusal when a run starts without input or history.
pub const EMPTY_MESSAGES_MESSAGE: &str = "empty messages: need input or history";

/// The one tool the core itself turns into a HITL prompt. Approval-style HITL
/// (shell / workspace / plan) is host policy, not core policy.
pub const HITL_TOOL: &str = "misc::ask_human";

/// Notice emitted when the model repeats a `callId` inside one turn. The
/// duplicate call is dropped: executing it twice would produce two results for
/// one UI block and an ambiguous tool history.
pub const DUPLICATE_CALL_ID_NOTICE: &str = "模型在单轮中返回了重复的 callId，重复的工具调用已忽略";

/// Retry budget for retryable model transport failures (`@waw/llm-compat`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RetryPolicy {
    /// Retries after the first failure. Zero disables retrying.
    pub attempts: u32,
    pub base_delay_ms: u64,
    pub max_delay_ms: u64,
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self {
            attempts: 5,
            base_delay_ms: 3_000,
            max_delay_ms: 30_000,
        }
    }
}

impl RetryPolicy {
    /// Wait before retry `retry` (1-based): 3s, 6s, 12s, 24s, 30s.
    pub fn delay_ms(&self, retry: u32) -> u64 {
        let exponent = retry.saturating_sub(1).min(16);
        self.base_delay_ms
            .saturating_mul(1u64 << exponent)
            .min(self.max_delay_ms)
    }
}

/// Everything one run needs beyond the ports.
pub struct RunRequest {
    /// Host-generated id (UUID at the adapters). Unique per live run.
    pub request_id: String,
    pub user_id: String,
    pub session_id: String,
    pub input: String,
    pub history: Vec<LlmMessage>,
    pub model: Option<String>,
    pub reasoning_effort: Option<waw_contracts::LlmReasoningEffort>,
    pub system_prompt: Option<String>,
    pub limit_tokens: Option<u64>,
    pub threshold_tokens: Option<u64>,
    /// Reminders supplied by the service when this run hits the hard limit.
    pub compaction: Option<CompactionOptions>,
    /// User messages typed while this run is streaming (Node `ActionQueue`).
    pub action_queue: Option<Arc<ActionQueue>>,
    pub retry: RetryPolicy,
    /// Initial delivery; a background run may have none and attach on `sync`.
    pub delivery: Option<Arc<dyn crate::ports::EventSink>>,
}

impl RunRequest {
    fn initial_messages(&self) -> Vec<LlmMessage> {
        let mut messages = self.history.clone();
        if !self.input.is_empty() {
            messages.push(LlmMessage::User {
                content: LlmUserContent::Text(self.input.clone()),
            });
        }
        messages
    }
}

/// Terminal result of one `execute_run`, for the adapter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunCompletion {
    Done {
        request_id: String,
    },
    Interrupted {
        request_id: String,
        reason: InterruptedReason,
    },
    Failed {
        request_id: String,
        message: String,
    },
    /// The session already had an active run; nothing was reserved.
    Rejected {
        request_id: String,
        active_request_id: String,
    },
}

/// Reserve the `(user, session)` slot **synchronously**, then run the loop.
pub async fn execute_run(
    registry: Arc<RunRegistry>,
    ports: RunPorts,
    request: RunRequest,
) -> RunCompletion {
    let started_at_ms = ports.clock.now_ms();
    let delivery = request.delivery.clone();
    let request_id = request.request_id.clone();
    let reserve = registry.try_reserve(ReserveRequest {
        request_id: request_id.clone(),
        user_id: request.user_id.clone(),
        session_id: request.session_id.clone(),
        started_at_ms,
        delivery: request.delivery.clone(),
    });
    let handle = match reserve {
        ReserveOutcome::Reserved(handle) => handle,
        ReserveOutcome::Busy(active) => {
            let active_request_id = active.request_id().to_string();
            if let Some(sink) = delivery {
                sink.emit(AgentStreamEvent::Error {
                    message: BUSY_SESSION_MESSAGE.to_string(),
                    request_id: active_request_id.clone(),
                });
            }
            return RunCompletion::Rejected {
                request_id,
                active_request_id,
            };
        }
    };
    // The guard releases the slot on every return path (and on panic unwinds).
    let _guard = RunGuard::new(Arc::clone(&registry), Arc::clone(&handle));

    let run = RunLoop {
        registry,
        ports: &ports,
        request: &request,
        handle: Arc::clone(&handle),
    };
    run.begin();
    let end = run.run_inner().await;
    run.finish(end).await
}

struct RunLoop<'a> {
    registry: Arc<RunRegistry>,
    ports: &'a RunPorts,
    request: &'a RunRequest,
    handle: Arc<ActiveRunHandle>,
}

impl RunLoop<'_> {
    fn now(&self) -> u64 {
        self.ports.clock.now_ms()
    }

    fn push(&self, event: AgentStreamEvent) {
        let now = self.now();
        self.handle.pipeline().push(event, now);
    }

    fn enter(&self, phase: RunPhase) {
        if self.handle.phase() == phase {
            return;
        }
        if !self.handle.enter_phase(phase) {
            debug_assert!(false, "illegal run phase transition to {phase:?}");
        }
    }

    fn cancel_reason(&self) -> InterruptedReason {
        self.handle
            .cancel()
            .reason()
            .unwrap_or(InterruptedReason::ClientAbort)
    }

    fn begin(&self) {
        self.enter(RunPhase::Preparing);
        let request_id = self.request.request_id.clone();
        self.handle.pipeline().send_all(vec![
            AgentStreamEvent::RunStarted {
                request_id: request_id.clone(),
                started_at: self.handle.started_at_iso(),
                session_id: self.request.session_id.clone(),
                limit_tokens: self.request.limit_tokens,
                threshold_tokens: self.request.threshold_tokens,
            },
            AgentStreamEvent::ToolCall {
                tool: SESSION_BINDING_TOOL.to_string(),
                args: json!({
                    "sessionId": self.request.session_id,
                    "requestId": request_id,
                }),
                call_id: SESSION_BINDING_CALL_ID.to_string(),
                request_id,
            },
        ]);
    }

    /// Compact once per run when the conversation crosses 90% of the window.
    /// Emits the blocking `context_stats` pair and the user notice exactly like
    /// Node's `compactContextInRun`; returns true when compaction was attempted.
    async fn compact_if_needed(&self, messages: &mut Vec<LlmMessage>) -> bool {
        let (Some(limit), Some(options)) = (self.request.limit_tokens, &self.request.compaction)
        else {
            return false;
        };
        if limit == 0 {
            return false;
        }
        let used = estimate_message_tokens(messages);
        if used as f64 <= limit as f64 * HARD_LIMIT_RATIO {
            return false;
        }
        let threshold = self.request.threshold_tokens.unwrap_or(0);
        self.push(AgentStreamEvent::ContextStats {
            request_id: self.request.request_id.clone(),
            session_id: self.request.session_id.clone(),
            used_tokens: used,
            limit_tokens: limit,
            threshold_tokens: threshold,
            compressed: false,
            compressing: Some(true),
            blocking: Some(true),
            reason: Some(ContextStatsReason::HardLimit),
        });
        let keep_recent = ((limit / 100) as usize).clamp(8, 64);
        let result = compress_context_if_needed(messages, threshold, limit, keep_recent, options);
        let after = result.estimated_tokens_after;
        if result.compressed {
            *messages = result.messages;
            self.save_messages(messages).await;
        }
        self.push(AgentStreamEvent::ContextStats {
            request_id: self.request.request_id.clone(),
            session_id: self.request.session_id.clone(),
            used_tokens: after,
            limit_tokens: limit,
            threshold_tokens: threshold,
            compressed: result.compressed,
            compressing: Some(false),
            blocking: Some(false),
            reason: Some(ContextStatsReason::HardLimit),
        });
        self.push(AgentStreamEvent::Notice {
            session_id: self.request.session_id.clone(),
            request_id: Some(self.request.request_id.clone()),
            message: if result.compressed {
                format!("上下文已达窗口 90%，已压缩（{used} → {after} tokens），本轮继续。")
            } else {
                "上下文已达窗口 90%，但没有可再压缩的内容；本轮继续。".to_owned()
            },
        });
        true
    }

    async fn run_inner(&self) -> InnerEnd {
        let mut messages = self.request.initial_messages();
        if messages.is_empty() {
            return InnerEnd::failed(EMPTY_MESSAGES_MESSAGE, messages);
        }
        let roots = match self
            .ports
            .workspace
            .resolve(
                self.request.user_id.clone(),
                self.request.session_id.clone(),
            )
            .await
        {
            Ok(roots) => roots,
            Err(error) => return InnerEnd::failed(error.message, messages),
        };
        self.save_messages(&messages).await;

        let mut compaction_attempted = false;
        loop {
            if self.handle.cancel().is_cancelled() {
                return InnerEnd::interrupted(self.cancel_reason(), messages, String::new());
            }
            if !compaction_attempted {
                compaction_attempted = self.compact_if_needed(&mut messages).await;
            }
            if let Some(queue) = &self.request.action_queue {
                if let Some(users) = queue.dequeue_users() {
                    messages.push(LlmMessage::User {
                        content: LlmUserContent::Text(merged_user_prompt(&users)),
                    });
                    messages.push(LlmMessage::User {
                        content: LlmUserContent::Text(QUEUED_INPUT_PRIORITY_REMINDER.to_owned()),
                    });
                    self.save_messages(&messages).await;
                }
            }
            self.enter(RunPhase::Streaming);
            let definitions = self.ports.tools.definitions();
            let turn = self.stream_turn(&messages, definitions).await;
            match turn {
                TurnEnd::Cancelled { text } => {
                    return InnerEnd::interrupted(self.cancel_reason(), messages, text)
                }
                TurnEnd::Failed(message) => return InnerEnd::failed(message, messages),
                TurnEnd::Completed(turn) => {
                    if turn.calls.is_empty() {
                        if !turn.text.is_empty() {
                            messages.push(LlmMessage::Assistant {
                                content: Some(turn.text),
                                tool_calls: None,
                            });
                            self.save_messages(&messages).await;
                        }
                        return InnerEnd::done(turn.finish_reason, messages);
                    }
                    let (calls, duplicates) = dedupe_calls(turn.calls);
                    if let Some(duplicate) = duplicates.first() {
                        self.push(AgentStreamEvent::Notice {
                            session_id: self.request.session_id.clone(),
                            request_id: Some(self.request.request_id.clone()),
                            message: format!("{DUPLICATE_CALL_ID_NOTICE}（callId: {duplicate}）"),
                        });
                    }
                    messages.push(assistant_message_with_calls(&turn.text, &calls));
                    self.save_messages(&messages).await;
                    if let Some(state) = self.execute_calls(&mut messages, &calls, &roots).await {
                        return InnerEnd::from(state, messages);
                    }
                }
            }
        }
    }

    /// Execute the turn's tool calls in order. Returns `Some(end)` when the run
    /// was cut short.
    async fn execute_calls(
        &self,
        messages: &mut Vec<LlmMessage>,
        calls: &[ParsedCall],
        roots: &ExecutionRoots,
    ) -> Option<EndState> {
        for call in calls {
            if self.handle.cancel().is_cancelled() {
                return Some(EndState::Interrupted {
                    reason: self.cancel_reason(),
                    partial_text: String::new(),
                });
            }
            self.push(AgentStreamEvent::ToolCall {
                tool: call.tool.clone(),
                args: call.args.clone(),
                call_id: call.call_id.clone(),
                request_id: self.request.request_id.clone(),
            });
            self.enter(RunPhase::ExecutingTool);
            let (result, result_text) = if call.tool == HITL_TOOL {
                self.enter(RunPhase::AwaitingHitl);
                let response = self.run_hitl(call, messages).await;
                self.enter(RunPhase::ExecutingTool);
                match response {
                    None => {
                        return Some(EndState::Interrupted {
                            reason: self.cancel_reason(),
                            partial_text: String::new(),
                        })
                    }
                    Some(response) => (
                        CallToolResult {
                            content: vec![ToolContent::Text {
                                text: response.clone(),
                            }],
                            is_error: None,
                            hooks: None,
                        },
                        response,
                    ),
                }
            } else {
                let tool_call = ToolCall {
                    call_id: call.call_id.clone(),
                    tool: call.tool.clone(),
                    args: call.args.clone(),
                    context: ToolCallContext {
                        user_id: self.request.user_id.clone(),
                        session_id: self.request.session_id.clone(),
                        request_id: self.request.request_id.clone(),
                        primary_root: roots.primary_root.clone(),
                        writable_roots: roots.writable_roots.clone(),
                        remote_target_id: roots.remote_target_id.clone(),
                        remote_workspace_root: roots.remote_workspace_root.clone(),
                    },
                };
                match self
                    .ports
                    .tools
                    .call(tool_call, self.handle.cancel().clone())
                    .await
                {
                    Ok(result) => {
                        if self.handle.cancel().is_cancelled() {
                            return Some(EndState::Interrupted {
                                reason: self.cancel_reason(),
                                partial_text: String::new(),
                            });
                        }
                        let text = serde_json::to_string(&result.content)
                            .unwrap_or_else(|_| "[]".to_string());
                        (result, text)
                    }
                    Err(error) => {
                        return Some(EndState::Failed {
                            message: error.message,
                        })
                    }
                }
            };
            self.push(AgentStreamEvent::ToolResult {
                call_id: call.call_id.clone(),
                result,
                request_id: self.request.request_id.clone(),
            });
            messages.push(LlmMessage::Tool {
                tool_call_id: call.call_id.clone(),
                content: result_text,
            });
            self.save_messages(messages).await;
        }
        None
    }

    /// Emit the prompt, block for an answer, and always close it out — even on
    /// interrupt, matching Node's resolver `finish()` which broadcasts
    /// `hitl_resolved` before the runner reports the interruption.
    async fn run_hitl(&self, call: &ParsedCall, messages: &[LlmMessage]) -> Option<String> {
        let hitl = build_pending_hitl(call, &self.request.session_id);
        let receiver = self.registry.register_hitl(&self.handle, &call.call_id);
        self.push(AgentStreamEvent::HumanInTheLoop {
            prompt: hitl.prompt.clone(),
            call_id: hitl.call_id.clone(),
            request_id: self.request.request_id.clone(),
            session_id: hitl.session_id.clone(),
            kind: hitl.kind,
            options: hitl.options.clone(),
            present: hitl.present.clone(),
            shell: hitl.shell.clone(),
            workspace: hitl.workspace.clone(),
            plan: hitl.plan.clone(),
        });
        self.save_checkpoint(CheckpointStatus::AwaitingHitl, messages, "")
            .await;
        let response = receiver.await;
        self.push(AgentStreamEvent::HitlResolved {
            call_id: call.call_id.clone(),
            session_id: self.request.session_id.clone(),
            request_id: Some(self.request.request_id.clone()),
        });
        self.save_checkpoint(CheckpointStatus::Running, messages, "")
            .await;
        if self.handle.cancel().is_cancelled() {
            return None;
        }
        response
    }

    async fn save_messages(&self, messages: &[LlmMessage]) {
        let _ = self
            .ports
            .sessions
            .save_messages(
                self.request.user_id.clone(),
                self.request.session_id.clone(),
                messages.to_vec(),
            )
            .await;
    }

    async fn save_checkpoint(
        &self,
        status: CheckpointStatus,
        messages: &[LlmMessage],
        partial_text: &str,
    ) {
        // Node attaches the streamed-but-unsaved assistant text on the interrupt
        // path (`persistInterruptedCheckpoint`); the live awaiting-HITL save
        // and failure saves pass an empty string and leave it out.
        let partial_assistant_text = (!partial_text.is_empty()).then(|| partial_text.to_owned());
        let checkpoint = RunCheckpoint {
            request_id: self.request.request_id.clone(),
            session_id: self.request.session_id.clone(),
            user_id: self.request.user_id.clone(),
            status,
            messages: messages.to_vec(),
            partial_assistant_text,
            pending_hitl: self.handle.pipeline().pending_hitl(),
            updated_at: iso8601_ms(self.now()),
        };
        let _ = self.ports.sessions.save_checkpoint(checkpoint).await;
    }

    /// Terminal events, exactly once, then release the reservation.
    async fn finish(&self, end: InnerEnd) -> RunCompletion {
        let now = self.now();
        let request_id = self.request.request_id.clone();
        let session_id = self.request.session_id.clone();
        self.enter(RunPhase::Finalizing);
        match end.state {
            EndState::Done { reason } => {
                self.handle.pipeline().push(
                    AgentStreamEvent::Done {
                        request_id: request_id.clone(),
                        reason,
                    },
                    now,
                );
                self.handle.pipeline().send(AgentStreamEvent::RunTiming {
                    request_id: request_id.clone(),
                    elapsed_ms: now.saturating_sub(self.handle.started_at_ms()),
                    ended_at: iso8601_ms(now),
                });
                self.enter(RunPhase::Done);
                self.registry.finish(&self.handle);
                self.handle.pipeline().send(AgentStreamEvent::RunEnded {
                    session_id,
                    request_id: request_id.clone(),
                    outcome: WireRunOutcome::Done,
                });
                RunCompletion::Done { request_id }
            }
            EndState::Interrupted {
                reason,
                partial_text,
            } => {
                let status = if self.handle.pipeline().pending_hitl().is_some() {
                    CheckpointStatus::AwaitingHitl
                } else {
                    CheckpointStatus::Interrupted
                };
                self.save_checkpoint(status, &end.messages, &partial_text)
                    .await;
                self.handle.pipeline().push(
                    AgentStreamEvent::Interrupted {
                        request_id: request_id.clone(),
                        session_id: session_id.clone(),
                        reason,
                    },
                    now,
                );
                self.enter(RunPhase::Interrupted);
                self.registry.finish(&self.handle);
                self.handle.pipeline().send(AgentStreamEvent::RunEnded {
                    session_id,
                    request_id: request_id.clone(),
                    outcome: WireRunOutcome::Interrupted,
                });
                RunCompletion::Interrupted { request_id, reason }
            }
            EndState::Failed { message } => {
                self.save_checkpoint(CheckpointStatus::Failed, &end.messages, "")
                    .await;
                self.handle.pipeline().push(
                    AgentStreamEvent::Error {
                        message: message.clone(),
                        request_id: request_id.clone(),
                    },
                    now,
                );
                self.enter(RunPhase::Failed);
                self.registry.finish(&self.handle);
                // Node parity: `runOutcome` is 'interrupted' only when the run
                // was aborted; a non-aborted failure broadcasts 'done' and is
                // distinguished by the separate `error` event.
                self.handle.pipeline().send(AgentStreamEvent::RunEnded {
                    session_id,
                    request_id: request_id.clone(),
                    outcome: WireRunOutcome::Done,
                });
                RunCompletion::Failed {
                    request_id,
                    message,
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Turn internals
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct ParsedCall {
    tool: String,
    call_id: String,
    args: Value,
}

struct CompletedTurn {
    text: String,
    calls: Vec<ParsedCall>,
    finish_reason: Option<String>,
    saw_item: bool,
}

enum TurnEnd {
    Completed(CompletedTurn),
    /// Cancelled mid-turn; `text` is the current turn's uncommitted output.
    Cancelled {
        text: String,
    },
    Failed(String),
}

enum EndState {
    Done {
        reason: Option<String>,
    },
    Interrupted {
        reason: InterruptedReason,
        /// Current turn's uncommitted text at abort time (Node
        /// `partialAssistantText`); empty when no stream was interrupted.
        partial_text: String,
    },
    Failed {
        message: String,
    },
}

struct InnerEnd {
    state: EndState,
    messages: Vec<LlmMessage>,
}

impl InnerEnd {
    fn done(reason: Option<String>, messages: Vec<LlmMessage>) -> Self {
        Self {
            state: EndState::Done { reason },
            messages,
        }
    }

    fn interrupted(
        reason: InterruptedReason,
        messages: Vec<LlmMessage>,
        partial_text: String,
    ) -> Self {
        Self {
            state: EndState::Interrupted {
                reason,
                partial_text,
            },
            messages,
        }
    }

    fn failed(message: impl Into<String>, messages: Vec<LlmMessage>) -> Self {
        Self {
            state: EndState::Failed {
                message: message.into(),
            },
            messages,
        }
    }

    fn from(state: EndState, messages: Vec<LlmMessage>) -> Self {
        Self { state, messages }
    }
}

fn dedupe_calls(calls: Vec<ParsedCall>) -> (Vec<ParsedCall>, Vec<String>) {
    let mut seen = std::collections::HashSet::new();
    let mut kept = Vec::with_capacity(calls.len());
    let mut duplicates = Vec::new();
    for call in calls {
        if seen.insert(call.call_id.clone()) {
            kept.push(call);
        } else if !duplicates.contains(&call.call_id) {
            duplicates.push(call.call_id.clone());
        }
    }
    (kept, duplicates)
}

fn assistant_message_with_calls(text: &str, calls: &[ParsedCall]) -> LlmMessage {
    LlmMessage::Assistant {
        content: (!text.is_empty()).then(|| text.to_string()),
        tool_calls: Some(
            calls
                .iter()
                .map(|call| LlmToolCall {
                    id: call.call_id.clone(),
                    tool_type: Some(LlmToolCallType::Function),
                    function: LlmFunctionCall {
                        name: call.tool.clone(),
                        arguments: call.args.to_string(),
                    },
                })
                .collect(),
        ),
    }
}

fn build_pending_hitl(call: &ParsedCall, session_id: &str) -> PendingHitl {
    let prompt = call
        .args
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let options = call
        .args
        .get("options")
        .cloned()
        .and_then(|value| serde_json::from_value::<Vec<HitlOption>>(value).ok())
        .filter(|options| !options.is_empty());
    PendingHitl {
        call_id: call.call_id.clone(),
        prompt,
        session_id: Some(session_id.to_string()),
        kind: Some(HitlKind::Prompt),
        options,
        shell: None,
        workspace: None,
        plan: None,
        present: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_delays_match_llm_compat() {
        let policy = RetryPolicy::default();
        assert_eq!(policy.delay_ms(1), 3_000);
        assert_eq!(policy.delay_ms(2), 6_000);
        assert_eq!(policy.delay_ms(3), 12_000);
        assert_eq!(policy.delay_ms(4), 24_000);
        assert_eq!(policy.delay_ms(5), 30_000);
        assert_eq!(policy.delay_ms(9), 30_000);
        assert_eq!(policy.delay_ms(0), 3_000);
    }

    #[test]
    fn duplicate_call_ids_keep_the_first_and_report_each_once() {
        let call = |id: &str, n: i64| ParsedCall {
            tool: "shell::exec".to_string(),
            call_id: id.to_string(),
            args: json!({ "n": n }),
        };
        let (kept, duplicates) =
            dedupe_calls(vec![call("a", 1), call("b", 2), call("a", 3), call("a", 4)]);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].call_id, "a");
        assert_eq!(kept[1].call_id, "b");
        assert_eq!(duplicates, vec!["a".to_string()]);
    }

    #[test]
    fn assistant_message_encodes_tool_calls_like_the_wire() {
        let message = assistant_message_with_calls(
            "thinking out loud",
            &[ParsedCall {
                tool: "shell::exec".to_string(),
                call_id: "c1".to_string(),
                args: json!({ "cmd": "ls" }),
            }],
        );
        match message {
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                assert_eq!(content.as_deref(), Some("thinking out loud"));
                let calls = tool_calls.expect("tool calls");
                assert_eq!(calls[0].id, "c1");
                assert_eq!(calls[0].function.name, "shell::exec");
                assert_eq!(calls[0].function.arguments, "{\"cmd\":\"ls\"}");
            }
            other => panic!("unexpected message {other:?}"),
        }
    }
}
