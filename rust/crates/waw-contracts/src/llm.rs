//! LLM wire messages and the Hub model catalogue.
//!
//! `llm-wire.ts` is the source for messages replayed to a provider (OpenAI
//! Chat-shaped; Anthropic/Responses adapters translate at the `waw-llm`
//! boundary). `llm.ts` supplies the shared reasoning-effort vocabulary and the
//! provider/model records that `waw-db` and `waw-llm` both need.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Reasoning strength shown in the UI; unsupported tiers are mapped by the
/// provider adapter, never dropped on the wire.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LlmReasoningEffort {
    Off,
    None,
    Minimal,
    Low,
    Medium,
    High,
    XHigh,
    Max,
}

impl LlmReasoningEffort {
    /// Exact wire value, plus the legacy `ultra` alias accepted by the TS
    /// `parseLlmReasoningEffort` helper.
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw {
            "off" => Some(Self::Off),
            "none" => Some(Self::None),
            "minimal" => Some(Self::Minimal),
            "low" => Some(Self::Low),
            "medium" => Some(Self::Medium),
            "high" => Some(Self::High),
            "xhigh" => Some(Self::XHigh),
            "max" | "ultra" => Some(Self::Max),
            _ => None,
        }
    }

    /// TS parity: unknown values fall back to the caller's default.
    pub fn parse(raw: Option<&str>, fallback: Self) -> Self {
        raw.and_then(Self::from_wire).unwrap_or(fallback)
    }
}

/// Provider wire dialect.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmWireFormat {
    OpenaiChat,
    AnthropicMessages,
    OpenaiResponses,
    GeminiNative,
}

/// How credentials are attached to upstream requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LlmAuthStrategy {
    Anthropic,
    Bearer,
    ClaudeAuth,
    Google,
    GoogleOauth,
}

/// Type discriminator on an OpenAI `tool_calls` entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LlmToolCallType {
    Function,
}

/// Function name + JSON-encoded arguments (`arguments` stays a string).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmFunctionCall {
    pub name: String,
    pub arguments: String,
}

/// One assistant `tool_calls` entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmToolCall {
    pub id: String,
    #[serde(rename = "type", default, skip_serializing_if = "Option::is_none")]
    pub tool_type: Option<LlmToolCallType>,
    pub function: LlmFunctionCall,
}

/// `image_url` payload for a vision user turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmImageUrl {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// One part of a multi-part user message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LlmUserContentPart {
    Text {
        text: String,
    },
    #[serde(rename = "image_url")]
    ImageUrl {
        image_url: LlmImageUrl,
    },
}

/// User content is either a plain string or an OpenAI-style part array.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum LlmUserContent {
    Text(String),
    Parts(Vec<LlmUserContentPart>),
}

/// One message replayed to the model (OpenAI Chat shape; snake_case fields).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "role", rename_all = "snake_case")]
pub enum LlmMessage {
    User {
        content: LlmUserContent,
    },
    Assistant {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        content: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tool_calls: Option<Vec<LlmToolCall>>,
    },
    Tool {
        tool_call_id: String,
        content: String,
    },
}

/// Multimodal capability flags (all default to enabled in the TS default).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmModelCapabilities {
    pub chat: bool,
    pub vision: bool,
    pub image_generation: bool,
}

impl LlmModelCapabilities {
    /// Mirrors `DEFAULT_LLM_MODEL_CAPABILITIES`.
    pub const fn all_enabled() -> Self {
        Self {
            chat: true,
            vision: true,
            image_generation: true,
        }
    }
}

/// Configured provider (never contains the plaintext API key).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmProviderEntry {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preset_id: Option<String>,
    pub base_url: String,
    pub wire_format: LlmWireFormat,
    pub auth_strategy: LlmAuthStrategy,
    pub temperature: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub website_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub has_api_key: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key_masked: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// One model belonging to a provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmModelEntry {
    pub id: String,
    pub provider_id: String,
    /// Upstream model name sent on the wire.
    pub model_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub active: bool,
    pub enabled: bool,
    pub capabilities: LlmModelCapabilities,
    pub context_tokens: u64,
    pub compress_threshold_tokens: u64,
    pub max_output_tokens: u64,
    pub reasoning_enabled: bool,
    pub reasoning_dialect: String,
    pub supported_reasoning_efforts: Vec<LlmReasoningEffort>,
    pub default_reasoning_effort: LlmReasoningEffort,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort_map: Option<BTreeMap<String, String>>,
    pub created_at: String,
    pub updated_at: String,
}

/// Hub snapshot: providers, models, and the active model id (`null` allowed).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmHubSnapshot {
    pub providers: Vec<LlmProviderEntry>,
    pub models: Vec<LlmModelEntry>,
    pub active_model_id: Option<String>,
}
