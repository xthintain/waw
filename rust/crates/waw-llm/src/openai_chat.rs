//! OpenAI Chat Completions wire adapter.
//!
//! Request body construction and SSE parsing mirror
//! `packages/llm-compat/src/wire/openai-chat.ts`:
//!
//! - `stream_options.include_usage` always on (the only exact token count the
//!   endpoint sends);
//! - content is held until the turn ends unless `stream_content` is set, so a
//!   tool round's planning prose becomes `thinking` rather than visible text;
//! - tool calls are accumulated by `index`, flushed at `[DONE]`/EOF, and a call
//!   whose arguments do not parse is dropped and named on the finish item;
//! - the Responses event protocol is detected on a chat request and reported as
//!   a typed wire-format mismatch instead of an empty turn.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;
use waw_contracts::llm::LlmWireFormat;

use crate::cancel::CancellationToken;
use crate::endpoint::build_upstream_url;
use crate::error::{ErrorKind, LlmError};
use crate::messages::prepare_messages_for_wire;
use crate::reasoning::{
    apply_reasoning_to_body, apply_sampling_to_body, is_local_or_private_llm_host,
    is_self_hosted_chat_preset, ReasoningContext,
};
use crate::sse::{SseDecoder, SseEvent};
use crate::think::{ReasoningStreamMixer, ThinkPart};
use crate::tools::{infer_tool_choice, prepare_openai_tools};
use crate::transport::{send_with_timeout, ByteStream, HttpRequest, Transport};
use crate::truncated::close_truncated_json;
use crate::types::{
    auth_headers, empty_stream, BoxFuture, Finish, FinishEnd, LlmRequest, LlmStream, Provider,
    ProviderProfile, RepairPredicate, StreamItem, INCOMPLETE_TOOL_CALL_REASON,
};

/// How much of an error body is read for the message (before the 4000-char
/// display bound). Keeps a hostile HTML page from being buffered forever.
const ERROR_BODY_READ_LIMIT: usize = 16 * 1024;

/// Any OpenAI Responses-protocol event frame (`response.created`, …).
fn responses_event_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#""type"\s*:\s*"response\."#).expect("static regex"))
}

/// Build the Chat Completions request body.
pub fn build_openai_chat_body(
    profile: &ProviderProfile,
    request: &LlmRequest,
) -> Result<Value, LlmError> {
    let outbound = prepare_messages_for_wire(&request.messages);
    let mut api_messages: Vec<Value> = Vec::with_capacity(outbound.len() + 1);
    if let Some(system) = request
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        api_messages.push(json!({"role": "system", "content": system}));
    }
    for message in &outbound {
        api_messages.push(
            serde_json::to_value(message)
                .map_err(|err| LlmError::config(format!("cannot encode message: {err}")))?,
        );
    }

    let mut body = Map::new();
    body.insert("model".to_string(), json!(profile.model));
    body.insert("stream".to_string(), json!(true));
    body.insert("stream_options".to_string(), json!({"include_usage": true}));
    body.insert("messages".to_string(), Value::Array(api_messages));

    if !request.tools.is_empty() {
        // Strict structured outputs break some self-hosted vLLM/SGLang builds
        // with an in-stream server_error; the TS adapter disabled strict there.
        let self_hosted = is_self_hosted_chat_preset(profile.preset_id.as_deref())
            || is_local_or_private_llm_host(Some(&profile.base_url));
        let prepared = prepare_openai_tools(&request.tools, !self_hosted);
        body.insert("tools".to_string(), Value::Array(prepared));
        let choice = request
            .tool_choice
            .unwrap_or_else(|| infer_tool_choice(&outbound, &request.tools));
        body.insert("tool_choice".to_string(), json!(choice.as_str()));
    }

    let context = ReasoningContext {
        wire_format: LlmWireFormat::OpenaiChat,
        base_url: Some(&profile.base_url),
        model: Some(&profile.model),
        preset_id: profile.preset_id.as_deref(),
        dialect: profile.reasoning_dialect.as_deref(),
    };
    apply_reasoning_to_body(&context, &mut body, request.reasoning_effort);
    apply_sampling_to_body(
        &context,
        &mut body,
        request.reasoning_effort,
        profile.temperature,
    );
    Ok(Value::Object(body))
}

/// OpenAI Chat Completions provider (one Hub model/profile per instance).
pub struct OpenAiChatProvider {
    transport: Arc<dyn Transport>,
    profile: ProviderProfile,
}

impl OpenAiChatProvider {
    pub fn new(transport: Arc<dyn Transport>, profile: ProviderProfile) -> Self {
        Self { transport, profile }
    }
}

impl Provider for OpenAiChatProvider {
    fn wire_format(&self) -> LlmWireFormat {
        LlmWireFormat::OpenaiChat
    }

    fn stream<'a>(&'a self, request: LlmRequest) -> BoxFuture<'a, Result<LlmStream, LlmError>> {
        Box::pin(async move {
            let url = build_upstream_url(&self.profile.base_url, LlmWireFormat::OpenaiChat);
            let headers = auth_headers(self.profile.auth_strategy, &self.profile);
            let body = build_openai_chat_body(&self.profile, &request)?;
            let http = HttpRequest::json(url.clone(), headers, &body)?;
            let cancel = request.cancel.clone();
            let response = match send_with_timeout(
                self.transport.as_ref(),
                http,
                &cancel,
                request.timeouts.request,
            )
            .await
            {
                Ok(response) => response,
                // An abort before headers is a normal end, not an error frame.
                Err(err) if err.kind() == ErrorKind::Cancelled => return Ok(empty_stream()),
                Err(err) => return Err(err),
            };
            if !(200..=299).contains(&response.status) {
                let text = crate::transport::read_error_body(
                    response.body,
                    &cancel,
                    ERROR_BODY_READ_LIMIT,
                )
                .await;
                return Err(LlmError::openai_http(
                    response.status,
                    &response.status_text,
                    &url,
                    &text,
                ));
            }
            Ok(parse_openai_sse(
                response.body,
                request.stream_content,
                request.repair_truncated_tool_args,
                request.timeouts.idle,
                cancel,
            ))
        })
    }
}

#[derive(Debug, Default)]
struct ToolCallDelta {
    index: Option<u64>,
    id: Option<String>,
    function: FunctionDelta,
}

#[derive(Debug, Default)]
struct FunctionDelta {
    name: Option<String>,
    arguments: Option<String>,
}

#[derive(Debug, Default)]
struct OpenAiDelta {
    error: Option<String>,
    content: Option<String>,
    reasoning: Option<String>,
    finish_reason: Option<String>,
    usage: Option<(Option<u64>, Option<u64>)>,
    tool_calls: Option<Vec<ToolCallDelta>>,
}

struct ToolCallAcc {
    id: String,
    name: String,
    args: String,
}

/// Incremental SSE parser; every network chunk may land at any byte boundary.
pub fn parse_openai_sse(
    body: ByteStream,
    stream_content: bool,
    repair: Option<RepairPredicate>,
    idle: Option<Duration>,
    cancel: CancellationToken,
) -> LlmStream {
    Box::pin(async_stream::stream! {
        let mut body = body;
        let mut decoder = SseDecoder::new();
        let mut state = OpenAiParseState::new(stream_content, repair);
        let mut cancelled = false;

        loop {
            if cancel.is_cancelled() {
                cancelled = true;
                break;
            }
            match read_chunk(&mut body, &cancel, idle).await {
                ReadOutcome::Chunk(bytes) => {
                    for event in decoder.feed(&bytes) {
                        match state.push_event(&event) {
                            Ok(items) => {
                                for item in items {
                                    yield Ok(item);
                                }
                            }
                            Err(err) => {
                                yield Err(err);
                                return;
                            }
                        }
                        if state.finished {
                            return;
                        }
                    }
                }
                ReadOutcome::End => break,
                ReadOutcome::Cancelled => {
                    cancelled = true;
                    break;
                }
                ReadOutcome::Timeout(limit) => {
                    yield Err(LlmError::stream_idle_timeout(limit.as_millis()));
                    return;
                }
                ReadOutcome::Error(err) => {
                    yield Err(err);
                    return;
                }
            }
        }

        if cancelled {
            // Mirror the TS abort path: release held text, emit no finish.
            for item in state.abort_flush() {
                yield Ok(item);
            }
            return;
        }

        for event in decoder.finish() {
            match state.push_event(&event) {
                Ok(items) => {
                    for item in items {
                        yield Ok(item);
                    }
                }
                Err(err) => {
                    yield Err(err);
                    return;
                }
            }
            if state.finished {
                return;
            }
        }
        for item in state.finish_eof() {
            yield Ok(item);
        }
    })
}

enum ReadOutcome {
    Chunk(Bytes),
    End,
    Cancelled,
    Timeout(Duration),
    Error(LlmError),
}

async fn read_chunk(
    body: &mut ByteStream,
    cancel: &CancellationToken,
    idle: Option<Duration>,
) -> ReadOutcome {
    if cancel.is_cancelled() {
        return ReadOutcome::Cancelled;
    }
    let next = body.next();
    let classify = |item: Option<Result<Bytes, LlmError>>| match item {
        Some(Ok(bytes)) => ReadOutcome::Chunk(bytes),
        Some(Err(err)) => ReadOutcome::Error(err),
        None => ReadOutcome::End,
    };
    match idle {
        Some(limit) => tokio::select! {
            _ = cancel.cancelled() => ReadOutcome::Cancelled,
            _ = tokio::time::sleep(limit) => ReadOutcome::Timeout(limit),
            item = next => classify(item),
        },
        None => tokio::select! {
            _ = cancel.cancelled() => ReadOutcome::Cancelled,
            item = next => classify(item),
        },
    }
}

struct OpenAiParseState {
    acc: Vec<(u64, ToolCallAcc)>,
    mixer: ReasoningStreamMixer,
    saw_tool_calls: bool,
    stop_reason: Option<String>,
    dropped_tool: Option<String>,
    finished: bool,
    repair: Option<RepairPredicate>,
}

impl OpenAiParseState {
    fn new(stream_content: bool, repair: Option<RepairPredicate>) -> Self {
        Self {
            acc: Vec::new(),
            mixer: ReasoningStreamMixer::new(stream_content),
            saw_tool_calls: false,
            stop_reason: None,
            dropped_tool: None,
            finished: false,
            repair,
        }
    }

    fn push_event(&mut self, event: &SseEvent) -> Result<Vec<StreamItem>, LlmError> {
        let mut items = Vec::new();
        for data in &event.data_lines {
            if self.finished {
                break;
            }
            self.push_data(data, &mut items)?;
        }
        Ok(items)
    }

    fn push_data(&mut self, data: &str, items: &mut Vec<StreamItem>) -> Result<(), LlmError> {
        let data = data.trim();
        if data.is_empty() {
            return Ok(());
        }
        if data == "[DONE]" {
            self.finish_done(items);
            self.finished = true;
            return Ok(());
        }
        if responses_event_regex().is_match(data) {
            let preview: String = data.chars().take(120).collect();
            return Err(LlmError::wire_mismatch(
                "openai_chat",
                "openai_responses",
                &format!("First event: {preview}"),
            ));
        }
        let Some(delta) = extract_openai_delta(data) else {
            // Malformed JSON chunk: ignore, matching JSON.parse + catch.
            return Ok(());
        };
        if let Some(error) = delta.error {
            return Err(LlmError::openai_stream(&error));
        }
        if let Some((prompt_tokens, completion_tokens)) = delta.usage {
            items.push(StreamItem::usage(prompt_tokens, completion_tokens));
        }
        let is_tool_finish = delta.finish_reason.as_deref() == Some("tool_calls");
        if let Some(reason) = delta.finish_reason {
            self.stop_reason = Some(reason);
        }
        if delta.reasoning.is_some() || delta.content.is_some() {
            for part in self
                .mixer
                .push(delta.reasoning.as_deref(), delta.content.as_deref())
            {
                emit_part(items, part, false);
            }
        }
        if is_tool_finish || delta.tool_calls.is_some() {
            self.saw_tool_calls = true;
        }
        if let Some(calls) = delta.tool_calls {
            for part in self.mixer.finish(true) {
                emit_part(items, part, true);
            }
            for call in calls {
                let index = call.index.unwrap_or(0);
                let acc = self.acc_mut(index);
                if let Some(id) = call.id.filter(|id| !id.is_empty()) {
                    acc.id = id;
                }
                if let Some(name) = call.function.name.filter(|name| !name.is_empty()) {
                    acc.name.push_str(&name);
                }
                if let Some(args) = call.function.arguments.filter(|args| !args.is_empty()) {
                    acc.args.push_str(&args);
                }
            }
        }
        Ok(())
    }

    fn acc_mut(&mut self, index: u64) -> &mut ToolCallAcc {
        if let Some(position) = self.acc.iter().position(|(idx, _)| *idx == index) {
            return &mut self.acc[position].1;
        }
        self.acc.push((
            index,
            ToolCallAcc {
                id: String::new(),
                name: String::new(),
                args: String::new(),
            },
        ));
        &mut self.acc.last_mut().expect("just pushed").1
    }

    fn flush_pending(&mut self, as_thinking: bool) -> Vec<StreamItem> {
        let mut items = Vec::new();
        for part in self.mixer.finish(as_thinking) {
            emit_part(&mut items, part, as_thinking);
        }
        items
    }

    fn emit_tool_calls(&mut self) -> (Vec<StreamItem>, bool) {
        let mut items = Vec::new();
        let mut dropped = false;
        for (_, acc) in std::mem::take(&mut self.acc) {
            match finalize_tool(&acc, self.repair.as_ref()) {
                Some(args) => items.push(StreamItem::ToolCall {
                    tool: acc.name,
                    args,
                    call_id: acc.id,
                }),
                None => {
                    dropped = true;
                    if self.dropped_tool.is_none() && !acc.name.is_empty() {
                        self.dropped_tool = Some(acc.name);
                    }
                }
            }
        }
        (items, dropped)
    }

    fn finish_done(&mut self, items: &mut Vec<StreamItem>) {
        let as_thinking = self.saw_tool_calls;
        items.extend(self.flush_pending(as_thinking));
        let (calls, dropped) = self.emit_tool_calls();
        items.extend(calls);
        let reason = if dropped {
            Some(INCOMPLETE_TOOL_CALL_REASON.to_string())
        } else {
            self.stop_reason.clone()
        };
        items.push(StreamItem::Finish(
            Finish::with_reason(FinishEnd::Done, reason).with_incomplete(self.dropped_tool.clone()),
        ));
    }

    fn finish_eof(&mut self) -> Vec<StreamItem> {
        let as_thinking = self.saw_tool_calls;
        let mut items = self.flush_pending(as_thinking);
        let (calls, dropped) = self.emit_tool_calls();
        items.extend(calls);
        let reason = if dropped {
            Some(INCOMPLETE_TOOL_CALL_REASON.to_string())
        } else {
            self.stop_reason.clone()
        };
        items.push(StreamItem::Finish(
            Finish::with_reason(FinishEnd::Eof, reason).with_incomplete(self.dropped_tool.clone()),
        ));
        items
    }

    fn abort_flush(&mut self) -> Vec<StreamItem> {
        let as_thinking = self.saw_tool_calls;
        self.flush_pending(as_thinking)
    }
}

fn finalize_tool(acc: &ToolCallAcc, repair: Option<&RepairPredicate>) -> Option<Value> {
    if acc.id.is_empty() || acc.name.is_empty() {
        return None;
    }
    let raw = if acc.args.is_empty() {
        "{}"
    } else {
        acc.args.as_str()
    };
    if let Ok(value) = serde_json::from_str::<Value>(raw) {
        return Some(value);
    }
    let repair = repair?;
    if !repair(&acc.name) {
        return None;
    }
    let closed = close_truncated_json(raw)?;
    serde_json::from_str::<Value>(&closed).ok()
}

fn emit_part(items: &mut Vec<StreamItem>, part: ThinkPart, text_as_thinking: bool) {
    match part {
        ThinkPart::Thinking(text) if !text.is_empty() => {
            items.push(StreamItem::thinking(text));
        }
        ThinkPart::Text(text) if !text.is_empty() => {
            if text_as_thinking {
                items.push(StreamItem::thinking(text));
            } else {
                items.push(StreamItem::text(text));
            }
        }
        _ => {}
    }
}

fn extract_openai_delta(data: &str) -> Option<OpenAiDelta> {
    let json: Value = serde_json::from_str(data).ok()?;
    if let Some(error) = json.get("error") {
        if let Some(message) = stream_error_message(error) {
            return Some(OpenAiDelta {
                error: Some(message),
                ..OpenAiDelta::default()
            });
        }
    }

    let choice = json
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first());
    let delta = choice.and_then(|choice| choice.get("delta"));
    let message = choice.and_then(|choice| choice.get("message"));
    let (delta_reasoning, delta_content) =
        split_content_field(delta.and_then(|delta| delta.get("content")));
    let (message_reasoning, message_content) =
        split_content_field(message.and_then(|message| message.get("content")));

    let reasoning = reasoning_from_unknown(delta.and_then(|delta| delta.get("reasoning_content")))
        .or_else(|| reasoning_from_unknown(delta.and_then(|delta| delta.get("reasoning"))))
        .or_else(|| non_empty(delta_reasoning))
        .or_else(|| reasoning_from_unknown(message.and_then(|m| m.get("reasoning_content"))))
        .or_else(|| reasoning_from_unknown(message.and_then(|m| m.get("reasoning"))))
        .or_else(|| non_empty(message_reasoning));
    let content = non_empty(delta_content).or_else(|| non_empty(message_content));

    let finish_reason = choice
        .and_then(|choice| choice.get("finish_reason"))
        .and_then(Value::as_str)
        .filter(|reason| !reason.is_empty())
        .map(str::to_string);

    let tool_calls_value = delta
        .and_then(|delta| delta.get("tool_calls"))
        .filter(|value| !value.is_null())
        .or_else(|| {
            message
                .and_then(|message| message.get("tool_calls"))
                .filter(|value| !value.is_null())
        });
    let tool_calls = tool_calls_value.and_then(Value::as_array).map(|calls| {
        calls
            .iter()
            .map(|call| ToolCallDelta {
                index: call.get("index").and_then(Value::as_u64),
                id: call
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_string),
                function: FunctionDelta {
                    name: call
                        .get("function")
                        .and_then(|function| function.get("name"))
                        .and_then(Value::as_str)
                        .filter(|name| !name.is_empty())
                        .map(str::to_string),
                    arguments: call
                        .get("function")
                        .and_then(|function| function.get("arguments"))
                        .and_then(Value::as_str)
                        .filter(|args| !args.is_empty())
                        .map(str::to_string),
                },
            })
            .collect()
    });

    Some(OpenAiDelta {
        error: None,
        content,
        reasoning,
        finish_reason,
        usage: openai_usage(json.get("usage")),
        tool_calls,
    })
}

/// Accept both `*_tokens` and the Responses-style `input/output`.
fn openai_usage(raw: Option<&Value>) -> Option<(Option<u64>, Option<u64>)> {
    let usage = raw?.as_object()?;
    let number = |key: &str| usage.get(key).and_then(non_negative_tokens);
    let prompt_tokens = number("prompt_tokens").or_else(|| number("input_tokens"));
    let completion_tokens = number("completion_tokens").or_else(|| number("output_tokens"));
    if prompt_tokens.is_none() && completion_tokens.is_none() {
        None
    } else {
        Some((prompt_tokens, completion_tokens))
    }
}

fn non_negative_tokens(value: &Value) -> Option<u64> {
    if let Some(number) = value.as_u64() {
        return Some(number);
    }
    value
        .as_f64()
        .filter(|number| number.is_finite() && *number >= 0.0)
        .map(|number| number as u64)
}

fn stream_error_message(error: &Value) -> Option<String> {
    if error.is_null() {
        return None;
    }
    if let Some(text) = error.as_str() {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
        return Some("server_error".to_string());
    }
    if !error.is_object() {
        return Some("server_error".to_string());
    }
    let message = error
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let error_type = error
        .get("type")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty());
    let code = error
        .get("code")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty());
    Some(
        message
            .or(error_type)
            .or(code)
            .unwrap_or("server_error")
            .to_string(),
    )
}

fn reasoning_from_unknown(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) if !text.is_empty() => Some(text.clone()),
        Some(Value::Object(map)) => map
            .get("content")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_string),
        _ => None,
    }
}

fn split_content_field(value: Option<&Value>) -> (String, String) {
    match value {
        Some(Value::String(text)) => (String::new(), text.clone()),
        Some(Value::Array(parts)) => {
            let mut reasoning = String::new();
            let mut content = String::new();
            for part in parts {
                let Some(part) = part.as_object() else {
                    continue;
                };
                let text = part
                    .get("text")
                    .and_then(Value::as_str)
                    .or_else(|| part.get("thinking").and_then(Value::as_str))
                    .unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                match part.get("type").and_then(Value::as_str) {
                    Some("thinking" | "reasoning" | "thought") => reasoning.push_str(text),
                    _ => content.push_str(text),
                }
            }
            (reasoning, content)
        }
        _ => (String::new(), String::new()),
    }
}

fn non_empty(text: String) -> Option<String> {
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::OpenAiTool;
    use serde_json::json;

    fn profile() -> ProviderProfile {
        ProviderProfile::new(
            "p",
            "n",
            "https://api.openai.com",
            "gpt-5",
            LlmWireFormat::OpenaiChat,
            waw_contracts::llm::LlmAuthStrategy::Bearer,
        )
    }

    #[test]
    fn body_always_requests_usage_and_streams() {
        let request = LlmRequest {
            messages: vec![waw_contracts::llm::LlmMessage::User {
                content: waw_contracts::llm::LlmUserContent::Text("hi".into()),
            }],
            ..LlmRequest::default()
        };
        let body = build_openai_chat_body(&profile(), &request).unwrap();
        assert_eq!(body["stream"], json!(true));
        assert_eq!(body["stream_options"], json!({"include_usage": true}));
        assert_eq!(body["messages"][0]["role"], json!("user"));
        assert!(body.get("temperature").is_none());
    }

    #[test]
    fn system_prompt_is_prepended_and_tools_get_strict_schema() {
        let request = LlmRequest {
            messages: vec![waw_contracts::llm::LlmMessage::User {
                content: waw_contracts::llm::LlmUserContent::Text("帮我跑 npm test".into()),
            }],
            system_prompt: Some("  be terse  ".into()),
            tools: vec![OpenAiTool::new(
                "shell::exec",
                json!({"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]}),
            )],
            ..LlmRequest::default()
        };
        let body = build_openai_chat_body(&profile(), &request).unwrap();
        assert_eq!(body["messages"][0]["role"], json!("system"));
        assert_eq!(body["messages"][0]["content"], json!("be terse"));
        assert_eq!(body["tool_choice"], json!("required"));
        assert_eq!(body["tools"][0]["function"]["strict"], json!(true));
        assert_eq!(
            body["tools"][0]["function"]["parameters"]["additionalProperties"],
            json!(false)
        );
    }

    #[test]
    fn self_hosted_omits_strict() {
        let host_profile = ProviderProfile {
            preset_id: Some("vllm".into()),
            base_url: "http://127.0.0.1:8000".into(),
            ..profile()
        };
        let request = LlmRequest {
            messages: vec![waw_contracts::llm::LlmMessage::User {
                content: waw_contracts::llm::LlmUserContent::Text("hi".into()),
            }],
            tools: vec![OpenAiTool::new("echo", json!({"type": "object"}))],
            ..LlmRequest::default()
        };
        let body = build_openai_chat_body(&host_profile, &request).unwrap();
        assert!(body["tools"][0]["function"].get("strict").is_none());
    }
}
