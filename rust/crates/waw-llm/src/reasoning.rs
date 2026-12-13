//! Reasoning-effort and sampling dialect mapping.
//!
//! Port of `reasoning.ts` + `sampling.ts`. The unified UI effort
//! (`off|none|minimal|low|medium|high|xhigh|max`) becomes different fields per
//! wire and per vendor; several upstreams reject the wrong field, so the
//! dialect inference (explicit Hub value, preset id, hostname) is part of the
//! observable request shape.
//!
//! Only the OpenAI Chat and Anthropic Messages adapters exist in this crate;
//! the Responses/Gemini helpers are ported because they are pure functions and
//! keep the effort vocabulary in one place for the later adapters.

use serde_json::{json, Map, Value};
use waw_contracts::llm::{LlmReasoningEffort, LlmWireFormat};

/// Wire-family dialect selected for one request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReasoningDialect {
    OpenaiChat,
    OpenaiChatDeepseek,
    OpenaiChatSglang,
    OpenaiResponses,
    AnthropicClaude,
    AnthropicDeepseek,
    GeminiNative,
    Noop,
}

impl ReasoningDialect {
    pub fn name(self) -> &'static str {
        match self {
            Self::OpenaiChat => "openai_chat",
            Self::OpenaiChatDeepseek => "openai_chat_deepseek",
            Self::OpenaiChatSglang => "openai_chat_sglang",
            Self::OpenaiResponses => "openai_responses",
            Self::AnthropicClaude => "anthropic_claude",
            Self::AnthropicDeepseek => "anthropic_deepseek",
            Self::GeminiNative => "gemini_native",
            Self::Noop => "noop",
        }
    }
}

/// Persisted/UI dialect string; `auto` and unknown values mean “infer”.
pub fn parse_reasoning_dialect(raw: Option<&str>) -> Option<ReasoningDialect> {
    match raw?.trim().to_lowercase().as_str() {
        "openai_chat" => Some(ReasoningDialect::OpenaiChat),
        "openai_chat_deepseek" => Some(ReasoningDialect::OpenaiChatDeepseek),
        "openai_chat_sglang" => Some(ReasoningDialect::OpenaiChatSglang),
        "openai_responses" => Some(ReasoningDialect::OpenaiResponses),
        "anthropic_claude" => Some(ReasoningDialect::AnthropicClaude),
        "anthropic_deepseek" => Some(ReasoningDialect::AnthropicDeepseek),
        "gemini_native" => Some(ReasoningDialect::GeminiNative),
        "noop" => Some(ReasoningDialect::Noop),
        _ => None,
    }
}

/// Inputs used to infer a dialect (`ReasoningApplyContext`).
#[derive(Debug, Clone, Copy)]
pub struct ReasoningContext<'a> {
    pub wire_format: LlmWireFormat,
    pub base_url: Option<&'a str>,
    pub model: Option<&'a str>,
    pub preset_id: Option<&'a str>,
    /// Explicit Hub dialect; `auto`/absent means infer.
    pub dialect: Option<&'a str>,
}

/// The wire value (`off`, `xhigh`, …) used in bodies and diagnostics.
pub fn reasoning_effort_name(effort: LlmReasoningEffort) -> &'static str {
    match effort {
        LlmReasoningEffort::Off => "off",
        LlmReasoningEffort::None => "none",
        LlmReasoningEffort::Minimal => "minimal",
        LlmReasoningEffort::Low => "low",
        LlmReasoningEffort::Medium => "medium",
        LlmReasoningEffort::High => "high",
        LlmReasoningEffort::XHigh => "xhigh",
        LlmReasoningEffort::Max => "max",
    }
}

fn dialect_fits_wire(dialect: ReasoningDialect, wire: LlmWireFormat) -> bool {
    if dialect == ReasoningDialect::Noop {
        return true;
    }
    match wire {
        LlmWireFormat::OpenaiChat => matches!(
            dialect,
            ReasoningDialect::OpenaiChat
                | ReasoningDialect::OpenaiChatDeepseek
                | ReasoningDialect::OpenaiChatSglang
        ),
        LlmWireFormat::OpenaiResponses => dialect == ReasoningDialect::OpenaiResponses,
        LlmWireFormat::AnthropicMessages => matches!(
            dialect,
            ReasoningDialect::AnthropicClaude | ReasoningDialect::AnthropicDeepseek
        ),
        LlmWireFormat::GeminiNative => dialect == ReasoningDialect::GeminiNative,
    }
}

/// Hostname of a base URL; tolerant of a missing scheme, as the TS helper was.
fn hostname(base_url: &str) -> Option<String> {
    let raw = base_url.trim().to_lowercase();
    if raw.is_empty() {
        return None;
    }
    let after_scheme = match raw.find("://") {
        Some(index) => &raw[index + 3..],
        None => raw.as_str(),
    };
    let end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..end];
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(rest) = host_port.strip_prefix('[') {
        let close = rest.find(']')?;
        return Some(rest[..close].to_string());
    }
    let host = host_port.split(':').next().unwrap_or(host_port);
    if host.is_empty() {
        None
    } else {
        Some(host.to_string())
    }
}

fn is_official_deepseek_host(base_url: &str) -> bool {
    let host = base_url.to_lowercase();
    host.contains("deepseek.com")
        || host.contains("siliconflow.cn")
        || host.contains("siliconflow.com")
}

fn is_loopback_host(host: &str) -> bool {
    host == "localhost" || host == "::1" || host == "0.0.0.0" || host.starts_with("127.")
}

fn is_private_ipv4(host: &str) -> bool {
    let octets: Vec<u8> = host
        .split('.')
        .map(|part| part.parse::<u8>().ok())
        .collect::<Option<Vec<_>>>()
        .unwrap_or_default();
    if octets.len() != 4 {
        return false;
    }
    match octets[0] {
        10 => true,
        172 => (16..=31).contains(&octets[1]),
        192 => octets[1] == 168,
        _ => false,
    }
}

/// Internal IP / localhost / explicit sglang|vllm URL.
pub fn is_local_or_private_llm_host(base_url: Option<&str>) -> bool {
    let Some(base_url) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let raw = base_url.to_lowercase();
    if raw.contains("sglang") || raw.contains("vllm") {
        return true;
    }
    let Some(host) = hostname(base_url) else {
        return false;
    };
    if host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0.0.0.0" {
        return true;
    }
    is_private_ipv4(&host)
}

/// Loopback usually means a gateway (`magpie`, LiteLLM), not a bare GPU server.
pub fn is_loopback_llm_host(base_url: Option<&str>) -> bool {
    let Some(base_url) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    hostname(base_url).is_some_and(|host| is_loopback_host(&host))
}

/// LAN-direct self-hosted service (not loopback).
pub fn is_private_lan_llm_host(base_url: Option<&str>) -> bool {
    let Some(base_url) = base_url.map(str::trim).filter(|value| !value.is_empty()) else {
        return false;
    };
    let raw = base_url.to_lowercase();
    if raw.contains("sglang") || raw.contains("vllm") {
        return true;
    }
    if is_loopback_llm_host(Some(base_url)) {
        return false;
    }
    is_local_or_private_llm_host(Some(base_url))
}

pub fn is_self_hosted_chat_preset(preset_id: Option<&str>) -> bool {
    let preset = preset_id.unwrap_or("").to_lowercase();
    preset == "sglang" || preset == "vllm" || preset.contains("sglang") || preset.contains("vllm")
}

/// Explicit Hub dialect wins only when it belongs to the selected wire family.
pub fn infer_reasoning_dialect(ctx: &ReasoningContext) -> ReasoningDialect {
    if let Some(explicit) = parse_reasoning_dialect(ctx.dialect) {
        if dialect_fits_wire(explicit, ctx.wire_format) {
            return explicit;
        }
    }
    match ctx.wire_format {
        LlmWireFormat::OpenaiResponses => ReasoningDialect::OpenaiResponses,
        LlmWireFormat::OpenaiChat => {
            if is_self_hosted_chat_preset(ctx.preset_id) || is_private_lan_llm_host(ctx.base_url) {
                ReasoningDialect::OpenaiChatSglang
            } else if ctx.base_url.is_some_and(is_official_deepseek_host) {
                ReasoningDialect::OpenaiChatDeepseek
            } else {
                ReasoningDialect::OpenaiChat
            }
        }
        LlmWireFormat::AnthropicMessages => {
            if ctx.base_url.is_some_and(is_official_deepseek_host) {
                ReasoningDialect::AnthropicDeepseek
            } else {
                ReasoningDialect::AnthropicClaude
            }
        }
        LlmWireFormat::GeminiNative => ReasoningDialect::GeminiNative,
    }
}

fn model_id(model: Option<&str>) -> String {
    model.unwrap_or("").to_lowercase()
}

fn is_grok_model(model: Option<&str>) -> bool {
    model_id(model).contains("grok")
}

fn has_gpt_5_tier(model: &str, min: u8) -> bool {
    const MARKER: &str = "gpt-5.";
    model.match_indices(MARKER).any(|(index, _)| {
        model[index + MARKER.len()..]
            .chars()
            .next()
            .and_then(|c| c.to_digit(10))
            .is_some_and(|digit| digit >= u32::from(min) && digit <= 9)
    })
}

fn has_standalone_word(model: &str, word: &str) -> bool {
    model
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|part| part == word)
}

/// GPT-5.5/5.6 family accepts `max`.
fn openai_accepts_max(model: Option<&str>) -> bool {
    let id = model_id(model);
    id.contains("gpt-5.6")
        || id.contains("5.6-sol")
        || has_standalone_word(&id, "sol")
        || id.contains("terra")
        || id.contains("luna")
        || has_gpt_5_tier(&id, 2)
        || id.contains("gpt-5.5")
}

/// GPT-5.1+ / Codex / Grok 4.6 accepts `xhigh`.
fn openai_accepts_xhigh(model: Option<&str>) -> bool {
    if openai_accepts_max(model) {
        return true;
    }
    let id = model_id(model);
    has_gpt_5_tier(&id, 1)
        || id.contains("codex-max")
        || id.contains("gpt-5.5")
        || id.contains("grok-4.6")
        || id.contains("grok-4.20")
}

fn map_openai_effort(effort: LlmReasoningEffort, model: Option<&str>) -> Option<&'static str> {
    match effort {
        LlmReasoningEffort::Off => is_grok_model(model).then_some("low"),
        LlmReasoningEffort::Max => Some(if openai_accepts_max(model) {
            "max"
        } else if openai_accepts_xhigh(model) {
            "xhigh"
        } else {
            "high"
        }),
        LlmReasoningEffort::XHigh => Some(if openai_accepts_xhigh(model) {
            "xhigh"
        } else {
            "high"
        }),
        LlmReasoningEffort::None => Some("none"),
        LlmReasoningEffort::Minimal => Some("minimal"),
        LlmReasoningEffort::Low => Some("low"),
        LlmReasoningEffort::Medium => Some("medium"),
        LlmReasoningEffort::High => Some("high"),
    }
}

fn map_deepseek_effort(effort: LlmReasoningEffort) -> Option<&'static str> {
    match effort {
        LlmReasoningEffort::Off | LlmReasoningEffort::None => None,
        LlmReasoningEffort::Low | LlmReasoningEffort::Minimal => Some("low"),
        LlmReasoningEffort::Max | LlmReasoningEffort::XHigh => Some("max"),
        _ => Some("high"),
    }
}

fn budget_tokens(effort: LlmReasoningEffort) -> Option<u64> {
    match effort {
        LlmReasoningEffort::Minimal => Some(512),
        LlmReasoningEffort::Low => Some(1_024),
        LlmReasoningEffort::Medium => Some(8_192),
        LlmReasoningEffort::High => Some(32_768),
        LlmReasoningEffort::XHigh => Some(65_536),
        LlmReasoningEffort::Max => Some(128_000),
        LlmReasoningEffort::Off | LlmReasoningEffort::None => None,
    }
}

/// Write the unified effort into the request body as the dialect's fields.
pub fn apply_reasoning_to_body(
    ctx: &ReasoningContext,
    body: &mut Map<String, Value>,
    effort: Option<LlmReasoningEffort>,
) {
    let Some(effort) = effort else {
        return;
    };
    match infer_reasoning_dialect(ctx) {
        ReasoningDialect::OpenaiChat => apply_openai_chat(body, effort, ctx.model),
        ReasoningDialect::OpenaiChatDeepseek => apply_openai_chat_deepseek(body, effort),
        ReasoningDialect::OpenaiChatSglang => {
            apply_openai_chat_sglang(body, effort, ctx.model.unwrap_or(""))
        }
        ReasoningDialect::OpenaiResponses => apply_openai_responses(body, effort, ctx.model),
        ReasoningDialect::AnthropicClaude => apply_anthropic_claude(body, effort),
        ReasoningDialect::AnthropicDeepseek => apply_anthropic_deepseek(body, effort),
        ReasoningDialect::GeminiNative => apply_gemini(body, effort),
        ReasoningDialect::Noop => {}
    }
}

fn apply_openai_chat(
    body: &mut Map<String, Value>,
    effort: LlmReasoningEffort,
    model: Option<&str>,
) {
    match map_openai_effort(effort, model) {
        None | Some("none") => {
            body.remove("reasoning_effort");
            body.remove("thinking");
        }
        Some(mapped) => {
            body.insert("reasoning_effort".to_string(), json!(mapped));
        }
    }
}

fn apply_openai_chat_deepseek(body: &mut Map<String, Value>, effort: LlmReasoningEffort) {
    if matches!(effort, LlmReasoningEffort::Off | LlmReasoningEffort::None) {
        body.insert("thinking".to_string(), json!({"type": "disabled"}));
        body.remove("reasoning_effort");
        return;
    }
    body.insert("thinking".to_string(), json!({"type": "enabled"}));
    body.insert(
        "reasoning_effort".to_string(),
        json!(map_deepseek_effort(effort).unwrap_or("high")),
    );
}

fn apply_openai_chat_sglang(
    body: &mut Map<String, Value>,
    effort: LlmReasoningEffort,
    model: &str,
) {
    let enabled = !matches!(effort, LlmReasoningEffort::Off | LlmReasoningEffort::None);
    let mut kwargs = match body.get("chat_template_kwargs") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    if model.to_lowercase().contains("qwen") {
        kwargs.insert("enable_thinking".to_string(), json!(enabled));
        kwargs.remove("thinking");
    } else {
        kwargs.insert("thinking".to_string(), json!(enabled));
        kwargs.remove("enable_thinking");
    }
    body.insert("chat_template_kwargs".to_string(), Value::Object(kwargs));
    body.remove("thinking");
    body.remove("reasoning_effort");
}

fn apply_openai_responses(
    body: &mut Map<String, Value>,
    effort: LlmReasoningEffort,
    model: Option<&str>,
) {
    match map_openai_effort(effort, model) {
        None => {
            body.insert("reasoning".to_string(), json!({"effort": "none"}));
        }
        Some(mapped) => {
            body.insert(
                "reasoning".to_string(),
                json!({"effort": mapped, "summary": "auto"}),
            );
        }
    }
}

fn apply_anthropic_claude(body: &mut Map<String, Value>, effort: LlmReasoningEffort) {
    if matches!(effort, LlmReasoningEffort::Off | LlmReasoningEffort::None) {
        body.remove("thinking");
        body.remove("output_config");
        return;
    }
    body.insert(
        "thinking".to_string(),
        json!({
            "type": "enabled",
            "budget_tokens": budget_tokens(effort).unwrap_or(8_192),
        }),
    );
    if matches!(effort, LlmReasoningEffort::XHigh | LlmReasoningEffort::Max) {
        let mut output = match body.get("output_config") {
            Some(Value::Object(map)) => map.clone(),
            _ => Map::new(),
        };
        output.insert("effort".to_string(), json!(reasoning_effort_name(effort)));
        body.insert("output_config".to_string(), Value::Object(output));
    }
    body.remove("temperature");
}

fn apply_anthropic_deepseek(body: &mut Map<String, Value>, effort: LlmReasoningEffort) {
    let Some(mapped) = map_deepseek_effort(effort) else {
        body.insert("thinking".to_string(), json!({"type": "disabled"}));
        body.remove("output_config");
        return;
    };
    let budget = match mapped {
        "low" => 1_024,
        "high" => 8_192,
        _ => 128_000,
    };
    body.insert(
        "thinking".to_string(),
        json!({"type": "enabled", "budget_tokens": budget}),
    );
    let mut output = match body.get("output_config") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    output.insert("effort".to_string(), json!(mapped));
    body.insert("output_config".to_string(), Value::Object(output));
}

fn apply_gemini(body: &mut Map<String, Value>, effort: LlmReasoningEffort) {
    let mut generation = match body.get("generationConfig") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    let mut thinking = Map::new();
    thinking.insert(
        "includeThoughts".to_string(),
        json!(!matches!(effort, LlmReasoningEffort::Off)),
    );
    match effort {
        LlmReasoningEffort::Off => {
            thinking.insert("thinkingBudget".to_string(), json!(0));
        }
        LlmReasoningEffort::Low => {
            thinking.insert("thinkingLevel".to_string(), json!("low"));
            thinking.insert("thinkingBudget".to_string(), json!(1_024));
        }
        LlmReasoningEffort::Medium => {
            thinking.insert("thinkingLevel".to_string(), json!("medium"));
            thinking.insert("thinkingBudget".to_string(), json!(8_192));
        }
        _ => {
            thinking.insert("thinkingLevel".to_string(), json!("high"));
            thinking.insert(
                "thinkingBudget".to_string(),
                json!(budget_tokens(effort).unwrap_or(32_768)),
            );
        }
    }
    generation.insert("thinkingConfig".to_string(), Value::Object(thinking));
    body.insert("generationConfig".to_string(), Value::Object(generation));
}

/// Write sampling fields once effort is known (thinking on ⇒ temperature 1 /
/// top_p 0.95; off ⇒ explicitly send a low temperature). `None` leaves the body
/// untouched, mirroring the TS `effort === undefined` guard.
pub fn apply_sampling_to_body(
    ctx: &ReasoningContext,
    body: &mut Map<String, Value>,
    effort: Option<LlmReasoningEffort>,
    temperature: f64,
) {
    let Some(effort) = effort else {
        return;
    };
    if !matches!(effort, LlmReasoningEffort::Off) {
        if infer_reasoning_dialect(ctx) == ReasoningDialect::AnthropicClaude {
            body.remove("temperature");
            body.remove("top_p");
            return;
        }
        body.insert("temperature".to_string(), json!(1.0));
        body.insert("top_p".to_string(), json!(0.95));
        return;
    }
    let temperature = if temperature.is_finite() {
        temperature.clamp(0.0, 0.2)
    } else {
        0.2
    };
    body.insert("temperature".to_string(), json!(temperature));
    body.remove("top_p");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx<'a>(
        wire: LlmWireFormat,
        base_url: &'a str,
        preset: Option<&'a str>,
    ) -> ReasoningContext<'a> {
        ReasoningContext {
            wire_format: wire,
            base_url: Some(base_url),
            model: Some("m"),
            preset_id: preset,
            dialect: None,
        }
    }

    #[test]
    fn official_hosts_and_private_addresses_are_detected() {
        assert!(is_official_deepseek_host("https://api.deepseek.com/v1"));
        assert!(is_local_or_private_llm_host(Some(
            "http://192.168.1.5:8000"
        )));
        assert!(is_local_or_private_llm_host(Some("http://10.0.0.2")));
        assert!(is_local_or_private_llm_host(Some("http://172.16.3.4")));
        assert!(!is_local_or_private_llm_host(Some("http://172.32.3.4")));
        assert!(is_loopback_llm_host(Some("http://localhost:8000")));
        assert!(!is_private_lan_llm_host(Some("http://localhost:8000")));
        assert!(is_private_lan_llm_host(Some("http://sglang.lan:30000")));
    }

    #[test]
    fn dialect_inference_follows_preset_host_and_wire() {
        assert_eq!(
            infer_reasoning_dialect(&ctx(
                LlmWireFormat::OpenaiChat,
                "https://api.openai.com",
                None
            )),
            ReasoningDialect::OpenaiChat
        );
        assert_eq!(
            infer_reasoning_dialect(&ctx(
                LlmWireFormat::OpenaiChat,
                "https://api.deepseek.com",
                None
            )),
            ReasoningDialect::OpenaiChatDeepseek
        );
        assert_eq!(
            infer_reasoning_dialect(&ctx(LlmWireFormat::OpenaiChat, "http://x", Some("vllm"))),
            ReasoningDialect::OpenaiChatSglang
        );
        assert_eq!(
            infer_reasoning_dialect(&ctx(
                LlmWireFormat::AnthropicMessages,
                "https://api.deepseek.com/anthropic",
                None
            )),
            ReasoningDialect::AnthropicDeepseek
        );
        // An OpenAI dialect on an Anthropic wire is ignored.
        let mut context = ctx(
            LlmWireFormat::AnthropicMessages,
            "https://api.anthropic.com",
            None,
        );
        context.dialect = Some("openai_chat");
        assert_eq!(
            infer_reasoning_dialect(&context),
            ReasoningDialect::AnthropicClaude
        );
    }

    #[test]
    fn openai_reasoning_and_sampling_fields() {
        let mut body = Map::new();
        apply_reasoning_to_body(
            &ctx(LlmWireFormat::OpenaiChat, "https://api.openai.com", None),
            &mut body,
            Some(LlmReasoningEffort::High),
        );
        assert_eq!(body["reasoning_effort"], json!("high"));
        apply_sampling_to_body(
            &ReasoningContext {
                wire_format: LlmWireFormat::OpenaiChat,
                base_url: Some("https://api.openai.com"),
                model: Some("m"),
                preset_id: None,
                dialect: None,
            },
            &mut body,
            Some(LlmReasoningEffort::High),
            0.7,
        );
        assert_eq!(body["temperature"], json!(1.0));
        assert_eq!(body["top_p"], json!(0.95));
    }

    #[test]
    fn off_sends_low_temperature_and_no_top_p() {
        let mut body = Map::new();
        apply_sampling_to_body(
            &ctx(LlmWireFormat::OpenaiChat, "https://api.openai.com", None),
            &mut body,
            Some(LlmReasoningEffort::Off),
            0.7,
        );
        assert_eq!(body["temperature"], json!(0.2));
        assert!(!body.contains_key("top_p"));
    }

    #[test]
    fn anthropic_claude_uses_thinking_budget_and_drops_temperature() {
        let mut body = Map::new();
        let mut context = ctx(
            LlmWireFormat::AnthropicMessages,
            "https://api.anthropic.com",
            None,
        );
        context.model = Some("claude-x");
        apply_reasoning_to_body(&context, &mut body, Some(LlmReasoningEffort::Max));
        assert_eq!(body["thinking"]["type"], json!("enabled"));
        assert_eq!(body["thinking"]["budget_tokens"], json!(128_000));
        assert_eq!(body["output_config"]["effort"], json!("max"));

        apply_sampling_to_body(&context, &mut body, Some(LlmReasoningEffort::Max), 0.7);
        assert!(!body.contains_key("temperature"));
    }

    #[test]
    fn deepseek_dialects_disable_thinking_explicitly() {
        let mut body = Map::new();
        apply_reasoning_to_body(
            &ctx(LlmWireFormat::OpenaiChat, "https://api.deepseek.com", None),
            &mut body,
            Some(LlmReasoningEffort::Off),
        );
        assert_eq!(body["thinking"], json!({"type": "disabled"}));
    }

    #[test]
    fn sglang_writes_boolean_template_kwargs_by_model_family() {
        let mut body = Map::new();
        let mut context = ctx(
            LlmWireFormat::OpenaiChat,
            "http://sglang:30000",
            Some("sglang"),
        );
        context.model = Some("Qwen/Qwen3-32B");
        apply_reasoning_to_body(&context, &mut body, Some(LlmReasoningEffort::Medium));
        assert_eq!(body["chat_template_kwargs"]["enable_thinking"], json!(true));
        assert!(!body.contains_key("reasoning_effort"));
    }
}
