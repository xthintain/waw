//! One model turn: streaming, attempt collection, and retry/retract policy.
//!
//! These are inherent methods on [`super::RunLoop`]; the child module keeps the
//! run state machine readable and still shares the loop's private state.

use waw_contracts::{AgentStreamEvent, LlmMessage, ToolDefinition};

use crate::ports::{LlmError, LlmEventStream, LlmRequest, LlmStreamItem};
use crate::stream_state;

use super::{CompletedTurn, ParsedCall, TurnEnd, EMPTY_STREAM_MESSAGE};

enum Attempt {
    Completed(CompletedTurn),
    /// Cancelled mid-stream; `text` is the current turn's uncommitted output
    /// (Node `onPartialText` at abort time).
    Cancelled {
        text: String,
    },
    Failed {
        error: LlmError,
        text: String,
        thinking: String,
    },
}

enum RetryStep {
    Retry,
    Fail(String),
    Cancelled,
}

impl super::RunLoop<'_> {
    /// Run one model turn, spending the retry budget and retracting partial
    /// output before each retry.
    pub(super) async fn stream_turn(
        &self,
        messages: &[LlmMessage],
        tools: Vec<ToolDefinition>,
    ) -> TurnEnd {
        let mut attempt: u32 = 0;
        loop {
            if self.handle.cancel().is_cancelled() {
                return TurnEnd::Cancelled {
                    text: String::new(),
                };
            }
            let request = LlmRequest {
                request_id: self.request.request_id.clone(),
                session_id: self.request.session_id.clone(),
                user_id: self.request.user_id.clone(),
                model: self.request.model.clone(),
                reasoning_effort: self.request.reasoning_effort,
                messages: messages.to_vec(),
                tools: tools.clone(),
                system_prompt: self.request.system_prompt.clone(),
            };
            let stream = match self
                .ports
                .llm
                .stream(request, self.handle.cancel().clone())
                .await
            {
                Ok(stream) => stream,
                Err(error) => match self.retry_step(&error, &mut attempt, "", "").await {
                    RetryStep::Retry => continue,
                    RetryStep::Fail(message) => return TurnEnd::Failed(message),
                    RetryStep::Cancelled => {
                        // The retry retracted this attempt's text; nothing of
                        // the current turn is still on screen.
                        return TurnEnd::Cancelled {
                            text: String::new(),
                        };
                    }
                },
            };
            match self.collect_attempt(stream).await {
                Attempt::Cancelled { text } => return TurnEnd::Cancelled { text },
                Attempt::Completed(completed) => {
                    if !completed.saw_item {
                        return TurnEnd::Failed(EMPTY_STREAM_MESSAGE.to_string());
                    }
                    return TurnEnd::Completed(completed);
                }
                Attempt::Failed {
                    error,
                    text,
                    thinking,
                } => {
                    if self.handle.cancel().is_cancelled() {
                        // A cancel observed right after a failed attempt keeps
                        // the attempt's text as the turn's partial output.
                        return TurnEnd::Cancelled { text };
                    }
                    match self
                        .retry_step(&error, &mut attempt, &text, &thinking)
                        .await
                    {
                        RetryStep::Retry => continue,
                        RetryStep::Fail(message) => return TurnEnd::Failed(message),
                        RetryStep::Cancelled => {
                            return TurnEnd::Cancelled {
                                text: String::new(),
                            };
                        }
                    }
                }
            }
        }
    }

    async fn collect_attempt(&self, mut stream: LlmEventStream) -> Attempt {
        let mut text = String::new();
        let mut thinking = String::new();
        let mut calls = Vec::new();
        let mut finish_reason = None;
        let mut saw_item = false;
        loop {
            let next = std::future::poll_fn(|cx| stream.as_mut().poll_next(cx)).await;
            if self.handle.cancel().is_cancelled() {
                return Attempt::Cancelled { text };
            }
            match next {
                None => {
                    return Attempt::Completed(CompletedTurn {
                        text,
                        calls,
                        finish_reason,
                        saw_item,
                    })
                }
                Some(Err(error)) => {
                    return Attempt::Failed {
                        error,
                        text,
                        thinking,
                    }
                }
                Some(Ok(item)) => {
                    saw_item = true;
                    match item {
                        LlmStreamItem::Text(chunk) => {
                            text.push_str(&chunk);
                            self.push(AgentStreamEvent::Token {
                                text: chunk,
                                request_id: self.request.request_id.clone(),
                            });
                        }
                        LlmStreamItem::Thinking(chunk) => {
                            thinking.push_str(&chunk);
                            self.push(AgentStreamEvent::Thinking {
                                text: chunk,
                                request_id: self.request.request_id.clone(),
                            });
                        }
                        LlmStreamItem::ToolCall {
                            tool,
                            call_id,
                            args,
                        } => calls.push(ParsedCall {
                            tool,
                            call_id,
                            args,
                        }),
                        LlmStreamItem::Finish { stop_reason, end } => {
                            finish_reason = stop_reason.or(end);
                        }
                    }
                }
            }
        }
    }

    /// One retry decision. Returns `Retry` after emitting the retract + notice
    /// and sleeping; the caller re-issues the same model request.
    async fn retry_step(
        &self,
        error: &LlmError,
        attempt: &mut u32,
        text: &str,
        thinking: &str,
    ) -> RetryStep {
        if !error.retryable || *attempt >= self.request.retry.attempts {
            return RetryStep::Fail(error.message.clone());
        }
        *attempt += 1;
        let retry = *attempt;
        let delay = self.request.retry.delay_ms(retry);
        let dropped_text = stream_state::utf16_len(text) as u64;
        let dropped_thinking = stream_state::utf16_len(thinking) as u64;
        if dropped_text > 0 || dropped_thinking > 0 {
            self.push(AgentStreamEvent::Retract {
                request_id: self.request.request_id.clone(),
                session_id: Some(self.request.session_id.clone()),
                drop_text_chars: (dropped_text > 0).then_some(dropped_text),
                drop_thinking_chars: (dropped_thinking > 0).then_some(dropped_thinking),
            });
        }
        let seconds = (delay as f64 / 1000.0).round() as u64;
        let reason = stream_state::truncate_utf16(&error.message, 300);
        self.push(AgentStreamEvent::Notice {
            session_id: self.request.session_id.clone(),
            request_id: Some(self.request.request_id.clone()),
            message: format!(
                "模型请求中断（{reason}），{seconds}s 后进行第 {retry}/{} 次重试",
                self.request.retry.attempts
            ),
        });
        self.ports
            .clock
            .sleep(delay, self.handle.cancel().clone())
            .await;
        if self.handle.cancel().is_cancelled() {
            RetryStep::Cancelled
        } else {
            RetryStep::Retry
        }
    }
}
