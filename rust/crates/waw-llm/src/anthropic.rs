//! Anthropic Messages wire adapter: provider plus incremental SSE parser.
//!
//! Request construction (content blocks, strict tools, `max_tokens`) lives in
//! [`crate::anthropic_body`]. The parser mirrors the second half of
//! `packages/llm-compat/src/wire/anthropic-messages.ts`:
//!
//! - usage is split across `message_start` (cached input included) and
//!   `message_delta` (cumulative output);
//! - `message_stop` emits usage → tool calls → finish; EOF emits tool calls →
//!   finish → usage; an abort emits only the usage already known;
//! - wire-safe tool names are decoded back to canonical names before emission.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt;
use serde_json::Value;
use waw_contracts::llm::LlmWireFormat;

use crate::cancel::CancellationToken;
use crate::endpoint::build_upstream_url;
use crate::error::{ErrorKind, LlmError};
use crate::sse::{SseDecoder, SseEvent};
use crate::tools::WireToolNameMap;
use crate::transport::{send_with_timeout, ByteStream, HttpRequest, Transport};
use crate::truncated::close_truncated_json;
use crate::types::{
    auth_headers, empty_stream, BoxFuture, Finish, FinishEnd, LlmRequest, LlmStream, Provider,
    ProviderProfile, RepairPredicate, StreamItem, INCOMPLETE_TOOL_CALL_REASON,
};

pub use crate::anthropic_body::{
    build_anthropic_body, build_anthropic_request, PreparedAnthropicRequest,
};

const ERROR_BODY_READ_LIMIT: usize = 16 * 1024;

/// Anthropic Messages provider.
pub struct AnthropicMessagesProvider {
    transport: Arc<dyn Transport>,
    profile: ProviderProfile,
}

impl AnthropicMessagesProvider {
    pub fn new(transport: Arc<dyn Transport>, profile: ProviderProfile) -> Self {
        Self { transport, profile }
    }
}

impl Provider for AnthropicMessagesProvider {
    fn wire_format(&self) -> LlmWireFormat {
        LlmWireFormat::AnthropicMessages
    }

    fn stream<'a>(&'a self, request: LlmRequest) -> BoxFuture<'a, Result<LlmStream, LlmError>> {
        Box::pin(async move {
            let url = build_upstream_url(&self.profile.base_url, LlmWireFormat::AnthropicMessages);
            let headers = auth_headers(self.profile.auth_strategy, &self.profile);
            let prepared = build_anthropic_request(&self.profile, &request)?;
            let http = HttpRequest::json(url, headers, &prepared.body)?;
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
                return Err(LlmError::anthropic_http(
                    response.status,
                    &response.status_text,
                    &text,
                ));
            }
            Ok(parse_anthropic_sse(
                response.body,
                prepared.names,
                request.repair_truncated_tool_args,
                request.timeouts.idle,
                cancel,
            ))
        })
    }
}

struct ToolAcc {
    id: String,
    name: String,
    args: String,
}

struct AnthropicParseState {
    acc: Vec<(u64, ToolAcc)>,
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    usage_sent: bool,
    stop_reason: Option<String>,
    saw_message_stop: bool,
    dropped_tool: Option<String>,
    names: WireToolNameMap,
    repair: Option<RepairPredicate>,
}

/// Incremental Anthropic SSE parser.
pub fn parse_anthropic_sse(
    body: ByteStream,
    names: WireToolNameMap,
    repair: Option<RepairPredicate>,
    idle: Option<Duration>,
    cancel: CancellationToken,
) -> LlmStream {
    Box::pin(async_stream::stream! {
        let mut body = body;
        let mut decoder = SseDecoder::new();
        let mut state = AnthropicParseState::new(names, repair);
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
            // The TS parser skipped leftover parsing on abort but still
            // reported accounting it had already received.
            for item in state.finish_aborted() {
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

impl AnthropicParseState {
    fn new(names: WireToolNameMap, repair: Option<RepairPredicate>) -> Self {
        Self {
            acc: Vec::new(),
            prompt_tokens: None,
            completion_tokens: None,
            usage_sent: false,
            stop_reason: None,
            saw_message_stop: false,
            dropped_tool: None,
            names,
            repair,
        }
    }

    fn push_event(&mut self, event: &SseEvent) -> Result<Vec<StreamItem>, LlmError> {
        let data = event.data();
        if data.is_empty() {
            return Ok(Vec::new());
        }
        let json: Value = match serde_json::from_str(data) {
            Ok(json) => json,
            // Malformed SSE block: ignore, matching the TS `catch { return }`.
            Err(_) => return Ok(Vec::new()),
        };
        let event_name = event.event.as_deref();
        if event_name == Some("error") || json.get("type").and_then(Value::as_str) == Some("error")
        {
            return Err(anthropic_error(&json));
        }

        let mut items = Vec::new();
        match event_name {
            Some("content_block_delta") => self.content_block_delta(&json, &mut items),
            Some("content_block_start") => self.content_block_start(&json),
            Some("message_start") => self.message_start(&json),
            Some("message_delta") => self.message_delta(&json),
            Some("message_stop") => self.message_stop(&mut items),
            _ => {}
        }
        Ok(items)
    }

    fn content_block_delta(&mut self, json: &Value, items: &mut Vec<StreamItem>) {
        let Some(delta) = json.get("delta") else {
            return;
        };
        match delta.get("type").and_then(Value::as_str) {
            Some("text_delta") => {
                if let Some(text) = delta
                    .get("text")
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
                {
                    items.push(StreamItem::text(text));
                }
            }
            Some("thinking_delta" | "reasoning_delta") => {
                if let Some(thinking) = delta
                    .get("thinking")
                    .and_then(Value::as_str)
                    .filter(|text| !text.is_empty())
                {
                    items.push(StreamItem::thinking(thinking));
                }
            }
            Some("input_json_delta") => {
                if let Some(partial) = delta.get("partial_json").and_then(Value::as_str) {
                    let index = json.get("index").and_then(Value::as_u64).unwrap_or(0);
                    let acc = self.acc_mut(index);
                    acc.args.push_str(partial);
                }
            }
            _ => {}
        }
    }

    fn content_block_start(&mut self, json: &Value) {
        let Some(block) = json.get("content_block") else {
            return;
        };
        if block.get("type").and_then(Value::as_str) != Some("tool_use") {
            return;
        }
        let index = json.get("index").and_then(Value::as_u64).unwrap_or(0);
        let acc = self.acc_upsert(index);
        acc.id = block
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        acc.name = block
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        acc.args.clear();
    }

    fn message_start(&mut self, json: &Value) {
        let Some(usage) = json.get("message").and_then(|message| message.get("usage")) else {
            return;
        };
        let positive = |key: &str| usage.get(key).and_then(non_negative_tokens).unwrap_or(0);
        // Cached input is billed differently but still fills the window.
        let input = positive("input_tokens")
            + positive("cache_creation_input_tokens")
            + positive("cache_read_input_tokens");
        if input > 0 {
            self.prompt_tokens = Some(input);
        }
        let output = positive("output_tokens");
        if output > 0 {
            self.completion_tokens = Some(output);
        }
    }

    fn message_delta(&mut self, json: &Value) {
        if let Some(reason) = json
            .get("delta")
            .and_then(|delta| delta.get("stop_reason"))
            .and_then(Value::as_str)
            .filter(|reason| !reason.is_empty())
        {
            self.stop_reason = Some(reason.to_string());
        }
        let Some(usage) = json.get("usage") else {
            return;
        };
        if let Some(output) = usage.get("output_tokens").and_then(non_negative_tokens) {
            self.completion_tokens = Some(output);
        }
        if self.prompt_tokens.is_none() {
            if let Some(input) = usage
                .get("input_tokens")
                .and_then(non_negative_tokens)
                .filter(|value| *value > 0)
            {
                self.prompt_tokens = Some(input);
            }
        }
    }

    fn message_stop(&mut self, items: &mut Vec<StreamItem>) {
        self.saw_message_stop = true;
        if let Some(usage) = self.usage_item() {
            items.push(usage);
        }
        let (calls, dropped) = self.flush_tool_calls();
        items.extend(calls);
        let override_reason = dropped.then_some(INCOMPLETE_TOOL_CALL_REASON);
        items.push(StreamItem::Finish(self.finish_item(override_reason)));
    }

    fn finish_eof(&mut self) -> Vec<StreamItem> {
        let mut items = Vec::new();
        if !self.saw_message_stop {
            let (calls, dropped) = self.flush_tool_calls();
            items.extend(calls);
            let override_reason = dropped.then_some(INCOMPLETE_TOOL_CALL_REASON);
            items.push(StreamItem::Finish(self.finish_item(override_reason)));
        }
        if let Some(usage) = self.usage_item() {
            items.push(usage);
        }
        items
    }

    fn finish_aborted(&mut self) -> Vec<StreamItem> {
        self.usage_item().into_iter().collect()
    }

    fn usage_item(&mut self) -> Option<StreamItem> {
        if self.usage_sent || (self.prompt_tokens.is_none() && self.completion_tokens.is_none()) {
            return None;
        }
        self.usage_sent = true;
        Some(StreamItem::usage(
            self.prompt_tokens,
            self.completion_tokens,
        ))
    }

    fn finish_item(&self, override_reason: Option<&str>) -> Finish {
        Finish {
            end: if self.saw_message_stop {
                FinishEnd::MessageStop
            } else {
                FinishEnd::Eof
            },
            stop_reason: override_reason
                .map(str::to_string)
                .or_else(|| self.stop_reason.clone()),
            incomplete_tool: self.dropped_tool.clone(),
        }
    }

    fn flush_tool_calls(&mut self) -> (Vec<StreamItem>, bool) {
        let mut items = Vec::new();
        let mut dropped = false;
        for (_, acc) in std::mem::take(&mut self.acc) {
            match finalize_tool(&acc, self.repair.as_ref()) {
                Some(args) => {
                    let tool = self.names.decode(&acc.name);
                    items.push(StreamItem::ToolCall {
                        tool,
                        args,
                        call_id: acc.id,
                    });
                }
                None => {
                    dropped = true;
                    if self.dropped_tool.is_none() && !acc.name.is_empty() {
                        self.dropped_tool = Some(self.names.decode(&acc.name));
                    }
                }
            }
        }
        (items, dropped)
    }

    fn acc_mut(&mut self, index: u64) -> &mut ToolAcc {
        if let Some(position) = self.acc.iter().position(|(idx, _)| *idx == index) {
            return &mut self.acc[position].1;
        }
        self.acc.push((index, empty_acc()));
        &mut self.acc.last_mut().expect("just pushed").1
    }

    /// `content_block_start` replaces any partially accumulated call at the
    /// index (the TS parser used `Map.set` with fresh fields).
    fn acc_upsert(&mut self, index: u64) -> &mut ToolAcc {
        if let Some(position) = self.acc.iter().position(|(idx, _)| *idx == index) {
            self.acc[position].1 = empty_acc();
            return &mut self.acc[position].1;
        }
        self.acc.push((index, empty_acc()));
        &mut self.acc.last_mut().expect("just pushed").1
    }
}

fn empty_acc() -> ToolAcc {
    ToolAcc {
        id: String::new(),
        name: String::new(),
        args: String::new(),
    }
}

fn finalize_tool(acc: &ToolAcc, repair: Option<&RepairPredicate>) -> Option<Value> {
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

fn anthropic_error(json: &Value) -> LlmError {
    let error = json.get("error");
    let message = error
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| preview(&serde_json::to_string(json).unwrap_or_default(), 200));
    let error_type = error
        .and_then(|error| error.get("type"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty());
    LlmError::anthropic_stream(&message, error_type)
}

fn preview(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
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
