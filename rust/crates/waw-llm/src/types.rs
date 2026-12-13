//! Public provider types: stream items, profiles, request context, and the
//! async [`Provider`] trait.
//!
//! Message shapes come from `waw-contracts` (`LlmMessage` / `LlmUserContent` /
//! `LlmReasoningEffort` / `LlmWireFormat`) so the Rust LLM surface never grows a
//! second copy of the cross-language contract (SPEC §1.3).

use std::fmt;
use std::pin::Pin;
use std::time::Duration;

use futures_core::Stream;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use waw_contracts::llm::{LlmAuthStrategy, LlmMessage, LlmReasoningEffort, LlmWireFormat};

use crate::cancel::CancellationToken;
use crate::error::LlmError;

/// Boxed future used by object-safe async traits.
pub type BoxFuture<'a, T> = Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;

/// The item stream a provider returns.
pub type LlmStream = Pin<Box<dyn Stream<Item = Result<StreamItem, LlmError>> + Send>>;

/// How the wire's own terminator ended the turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FinishEnd {
    /// Anthropic `message_stop`.
    MessageStop,
    /// OpenAI chat `data: [DONE]`.
    Done,
    /// OpenAI Responses `response.completed` (reserved; no adapter yet).
    Completed,
    /// The body closed before the protocol terminator (cut socket / proxy).
    Eof,
}

impl FinishEnd {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MessageStop => "message_stop",
            Self::Done => "done",
            Self::Completed => "completed",
            Self::Eof => "eof",
        }
    }
}

/// Final item of one attempt. `stop_reason` is the provider's own reason
/// (`end_turn`, `stop`, `max_tokens`, …); `incomplete_tool` names the first call
/// whose arguments had to be dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Finish {
    pub end: FinishEnd,
    #[serde(
        rename = "stopReason",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub stop_reason: Option<String>,
    #[serde(
        rename = "incompleteTool",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub incomplete_tool: Option<String>,
}

impl Finish {
    pub fn new(end: FinishEnd) -> Self {
        Self {
            end,
            stop_reason: None,
            incomplete_tool: None,
        }
    }

    pub fn with_reason(end: FinishEnd, stop_reason: Option<String>) -> Self {
        Self {
            end,
            stop_reason,
            incomplete_tool: None,
        }
    }

    pub fn with_incomplete(mut self, tool: Option<String>) -> Self {
        self.incomplete_tool = tool;
        self
    }
}

/// One streaming item, serialized with the same discriminators and field names
/// as the TS `LlmStreamItem` union.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamItem {
    Text {
        text: String,
    },
    Thinking {
        text: String,
    },
    #[serde(rename = "tool_call")]
    ToolCall {
        tool: String,
        args: Value,
        #[serde(rename = "callId")]
        call_id: String,
    },
    Usage {
        #[serde(
            rename = "promptTokens",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        prompt_tokens: Option<u64>,
        #[serde(
            rename = "completionTokens",
            default,
            skip_serializing_if = "Option::is_none"
        )]
        completion_tokens: Option<u64>,
    },
    Finish(Finish),
}

impl StreamItem {
    pub fn text(text: impl Into<String>) -> Self {
        Self::Text { text: text.into() }
    }

    pub fn thinking(text: impl Into<String>) -> Self {
        Self::Thinking { text: text.into() }
    }

    pub fn usage(prompt_tokens: Option<u64>, completion_tokens: Option<u64>) -> Self {
        Self::Usage {
            prompt_tokens,
            completion_tokens,
        }
    }
}

/// Why an attempt ended, mirroring `INCOMPLETE_TOOL_CALL_REASON` and
/// `classifyLlmFinish`'s vocabulary.
pub const INCOMPLETE_TOOL_CALL_REASON: &str = "incomplete_tool_call";

/// Upstream output cap for Anthropic Messages (`max_tokens` is mandatory).
/// Same value as `MAX_OUTPUT_TOKENS`: the largest the provider accepts.
pub const MAX_OUTPUT_TOKENS: u64 = 393_216;

/// Clean wrapper around a provider credential.
///
/// `Debug` redacts the value and there is no `Display`/`Serialize`, so a stray
/// `{:?}` in an error or test failure cannot leak the key into logs
/// (SPEC §1.6, A-14). Read it only when building auth headers.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiKey(String);

impl ApiKey {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// Explicitly expose the secret. Only the auth-header builder should call
    /// this; never format the result.
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.trim().is_empty()
    }
}

impl fmt::Debug for ApiKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ApiKey(***)")
    }
}

/// Per-run provider configuration. The Hub persists these fields; the key is
/// plaintext at runtime and never serialized by this crate.
#[derive(Debug, Clone)]
pub struct ProviderProfile {
    pub id: String,
    pub name: String,
    pub preset_id: Option<String>,
    pub base_url: String,
    pub api_key: Option<ApiKey>,
    /// Upstream model name sent on the wire.
    pub model: String,
    pub wire_format: LlmWireFormat,
    pub auth_strategy: LlmAuthStrategy,
    /// Explicit Hub reasoning dialect (`auto`/absent means infer).
    pub reasoning_dialect: Option<String>,
    pub temperature: f64,
}

impl ProviderProfile {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        base_url: impl Into<String>,
        model: impl Into<String>,
        wire_format: LlmWireFormat,
        auth_strategy: LlmAuthStrategy,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            preset_id: None,
            base_url: base_url.into(),
            api_key: None,
            model: model.into(),
            wire_format,
            auth_strategy,
            reasoning_dialect: None,
            temperature: 0.0,
        }
    }

    pub fn with_api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(ApiKey::new(key));
        self
    }

    pub fn with_preset(mut self, preset_id: impl Into<String>) -> Self {
        self.preset_id = Some(preset_id.into());
        self
    }

    pub fn with_reasoning_dialect(mut self, dialect: impl Into<String>) -> Self {
        self.reasoning_dialect = Some(dialect.into());
        self
    }

    pub fn with_temperature(mut self, temperature: f64) -> Self {
        self.temperature = temperature;
        self
    }

    fn api_key_text(&self) -> &str {
        self.api_key.as_ref().map(ApiKey::expose).unwrap_or("")
    }
}

/// One tool advertised to the upstream. Internal shape; each wire serializes it
/// in its own dialect (`function` object for OpenAI, flat for Anthropic).
#[derive(Debug, Clone, PartialEq)]
pub struct OpenAiTool {
    pub name: String,
    pub description: Option<String>,
    pub parameters: Value,
}

impl OpenAiTool {
    pub fn new(name: impl Into<String>, parameters: Value) -> Self {
        Self {
            name: name.into(),
            description: None,
            parameters,
        }
    }

    pub fn with_description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }
}

/// Explicit tool-choice override; omitted means infer from the last message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolChoice {
    Auto,
    Required,
    None,
}

impl ToolChoice {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Required => "required",
            Self::None => "none",
        }
    }
}

/// Local deadlines. `None` mirrors the Node adapters, which rely on the
/// gateway/proxy timeout instead of `fetch` timers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Timeouts {
    /// Deadline for connecting and receiving response headers.
    pub request: Option<Duration>,
    /// Maximum gap between SSE bytes while streaming.
    pub idle: Option<Duration>,
}

/// Decide per tool whether a call cut inside a string value may be closed
/// instead of dropped (`closeTruncatedJson`).
pub type RepairPredicate = Box<dyn Fn(&str) -> bool + Send + Sync>;

/// Everything an adapter needs for one request, mirroring `LlmWireContext`.
pub struct LlmRequest {
    pub messages: Vec<LlmMessage>,
    pub tools: Vec<OpenAiTool>,
    pub tool_choice: Option<ToolChoice>,
    pub reasoning_effort: Option<LlmReasoningEffort>,
    pub system_prompt: Option<String>,
    /// Emit content immediately instead of holding it until the turn ends.
    pub stream_content: bool,
    pub repair_truncated_tool_args: Option<RepairPredicate>,
    pub timeouts: Timeouts,
    pub cancel: CancellationToken,
}

impl Default for LlmRequest {
    fn default() -> Self {
        Self {
            messages: Vec::new(),
            tools: Vec::new(),
            tool_choice: None,
            reasoning_effort: None,
            system_prompt: None,
            stream_content: false,
            repair_truncated_tool_args: None,
            timeouts: Timeouts::default(),
            cancel: CancellationToken::new(),
        }
    }
}

impl fmt::Debug for LlmRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("LlmRequest")
            .field("messages", &self.messages.len())
            .field("tools", &self.tools.len())
            .field("tool_choice", &self.tool_choice)
            .field("reasoning_effort", &self.reasoning_effort)
            .field(
                "system_prompt",
                &self.system_prompt.as_ref().map(|_| "<set>"),
            )
            .field("stream_content", &self.stream_content)
            .field("timeouts", &self.timeouts)
            .finish_non_exhaustive()
    }
}

/// An async provider adapter. Object-safe so the registry can hand out
/// `Box<dyn Provider>` (same seam `waw-agent` injects in tests).
pub trait Provider: Send + Sync {
    fn wire_format(&self) -> LlmWireFormat;

    /// Send the request and return the item stream. Failures while connecting
    /// or before the body starts surface here with their observable message;
    /// failures mid-stream arrive as `Err` items.
    fn stream<'a>(&'a self, request: LlmRequest) -> BoxFuture<'a, Result<LlmStream, LlmError>>;
}

/// An empty stream used when cancellation wins before headers arrive.
pub(crate) fn empty_stream() -> LlmStream {
    Box::pin(futures_util::stream::empty())
}

/// The auth-header input for both adapters (`buildAuthHeaders`).
pub(crate) fn auth_headers(
    strategy: LlmAuthStrategy,
    profile: &ProviderProfile,
) -> Vec<(String, String)> {
    let key = profile.api_key_text().trim();
    let mut headers: Vec<(String, String)> = Vec::new();
    match strategy {
        LlmAuthStrategy::Anthropic => {
            headers.push(("anthropic-version".into(), "2023-06-01".into()));
            if !key.is_empty() {
                headers.push(("x-api-key".into(), key.to_string()));
            }
        }
        LlmAuthStrategy::Bearer | LlmAuthStrategy::ClaudeAuth => {
            if !key.is_empty() {
                headers.push(("authorization".into(), format!("Bearer {key}")));
            }
        }
        LlmAuthStrategy::Google => {
            if !key.is_empty() {
                headers.push(("x-goog-api-key".into(), key.to_string()));
            }
        }
        LlmAuthStrategy::GoogleOauth => {
            if !key.is_empty() {
                headers.push(("authorization".into(), format!("Bearer {key}")));
            }
            headers.push(("x-goog-api-client".into(), "GeminiCLI/1.0".into()));
        }
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn api_key_debug_is_redacted() {
        let key = ApiKey::new("sk-secret-value");
        let text = format!("{key:?}");
        assert_eq!(text, "ApiKey(***)");
        assert!(!text.contains("secret"));
    }

    #[test]
    fn stream_items_serialize_like_the_ts_union() {
        let items = [
            StreamItem::text("hi"),
            StreamItem::thinking("plan"),
            StreamItem::ToolCall {
                tool: "echo".into(),
                args: json!({"x": 1}),
                call_id: "c1".into(),
            },
            StreamItem::usage(Some(10), Some(2)),
            StreamItem::Finish(
                Finish::with_reason(FinishEnd::Done, Some("stop".into()))
                    .with_incomplete(Some("echo".into())),
            ),
        ];
        let values: Vec<Value> = items
            .iter()
            .map(|item| serde_json::to_value(item).unwrap())
            .collect();
        assert_eq!(values[0], json!({"type": "text", "text": "hi"}));
        assert_eq!(values[2]["callId"], json!("c1"));
        assert_eq!(
            values[3],
            json!({"type": "usage", "promptTokens": 10, "completionTokens": 2})
        );
        assert_eq!(values[4]["type"], json!("finish"));
        assert_eq!(values[4]["end"], json!("done"));
        assert_eq!(values[4]["stopReason"], json!("stop"));
        assert_eq!(values[4]["incompleteTool"], json!("echo"));
    }

    #[test]
    fn auth_headers_match_build_auth_headers() {
        let profile = ProviderProfile::new(
            "p",
            "n",
            "https://x",
            "m",
            LlmWireFormat::OpenaiChat,
            LlmAuthStrategy::Bearer,
        )
        .with_api_key(" sk-1 ");
        let headers = auth_headers(LlmAuthStrategy::Bearer, &profile);
        assert_eq!(
            headers,
            vec![("authorization".into(), "Bearer sk-1".into())]
        );

        let empty = ProviderProfile::new(
            "p",
            "n",
            "http://localhost:8000",
            "m",
            LlmWireFormat::AnthropicMessages,
            LlmAuthStrategy::Anthropic,
        );
        let headers = auth_headers(LlmAuthStrategy::Anthropic, &empty);
        assert_eq!(
            headers,
            vec![("anthropic-version".into(), "2023-06-01".into())]
        );
    }
}
