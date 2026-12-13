//! Provider endpoint URL construction and wire-format naming.
//!
//! Port of `packages/llm-compat/src/endpoint.ts`. The base URL handling is
//! intentionally identical: a Hub provider may store `https://api.x/v1`,
//! `https://api.x/v1/chat/completions`, or a gateway root, and the old adapter
//! appended only the missing suffix.

use waw_contracts::llm::LlmWireFormat;

const CHAT_PATH: &str = "/v1/chat/completions";
const MESSAGES_PATH: &str = "/v1/messages";
const RESPONSES_PATH: &str = "/v1/responses";

/// The exact lower-case spelling used on the JSON wire and in Hub records.
pub fn wire_format_name(wire: LlmWireFormat) -> &'static str {
    match wire {
        LlmWireFormat::OpenaiChat => "openai_chat",
        LlmWireFormat::AnthropicMessages => "anthropic_messages",
        LlmWireFormat::OpenaiResponses => "openai_responses",
        LlmWireFormat::GeminiNative => "gemini_native",
    }
}

/// cc-switch `apiFormat` normalization: `anthropic` is an alias, everything
/// unknown falls back to `openai_chat`.
pub fn normalize_wire_format(raw: Option<&str>) -> LlmWireFormat {
    match raw {
        Some("openai_chat") => LlmWireFormat::OpenaiChat,
        Some("openai_responses") => LlmWireFormat::OpenaiResponses,
        Some("gemini_native") => LlmWireFormat::GeminiNative,
        Some("anthropic") | Some("anthropic_messages") => LlmWireFormat::AnthropicMessages,
        _ => LlmWireFormat::OpenaiChat,
    }
}

fn trim_base(url: &str) -> &str {
    url.trim_end_matches('/')
}

/// Full upstream URL for the selected wire format.
pub fn build_upstream_url(base_url: &str, wire: LlmWireFormat) -> String {
    let base = trim_base(base_url);
    match wire {
        LlmWireFormat::AnthropicMessages => {
            if base.ends_with(MESSAGES_PATH) {
                base.to_string()
            } else if base.ends_with("/anthropic") {
                format!("{base}{MESSAGES_PATH}")
            } else if base.ends_with("/v1") {
                format!("{base}/messages")
            } else {
                format!("{base}{MESSAGES_PATH}")
            }
        }
        LlmWireFormat::OpenaiResponses => {
            if base.ends_with(RESPONSES_PATH) {
                base.to_string()
            } else if base.ends_with("/v1") {
                format!("{base}/responses")
            } else {
                format!("{base}{RESPONSES_PATH}")
            }
        }
        LlmWireFormat::GeminiNative => base.to_string(),
        LlmWireFormat::OpenaiChat => {
            if base.ends_with(CHAT_PATH) {
                base.to_string()
            } else if base.ends_with("/v1") {
                format!("{base}/chat/completions")
            } else {
                format!("{base}{CHAT_PATH}")
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_url_handles_every_stored_base_shape() {
        for base in [
            "https://api.openai.com",
            "https://api.openai.com/",
            "https://api.openai.com/v1",
            "https://api.openai.com/v1/",
        ] {
            assert_eq!(
                build_upstream_url(base, LlmWireFormat::OpenaiChat),
                "https://api.openai.com/v1/chat/completions"
            );
        }
        assert_eq!(
            build_upstream_url("https://x/v1/chat/completions/", LlmWireFormat::OpenaiChat),
            "https://x/v1/chat/completions"
        );
    }

    #[test]
    fn anthropic_url_handles_anthropic_and_v1_suffixes() {
        assert_eq!(
            build_upstream_url(
                "https://api.anthropic.com",
                LlmWireFormat::AnthropicMessages
            ),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_upstream_url("https://x/anthropic", LlmWireFormat::AnthropicMessages),
            "https://x/anthropic/v1/messages"
        );
        assert_eq!(
            build_upstream_url("https://x/v1", LlmWireFormat::AnthropicMessages),
            "https://x/v1/messages"
        );
        assert_eq!(
            build_upstream_url("https://x/v1/messages", LlmWireFormat::AnthropicMessages),
            "https://x/v1/messages"
        );
    }

    #[test]
    fn wire_format_names_are_the_wire_spellings() {
        assert_eq!(wire_format_name(LlmWireFormat::OpenaiChat), "openai_chat");
        assert_eq!(
            wire_format_name(LlmWireFormat::AnthropicMessages),
            "anthropic_messages"
        );
        assert_eq!(
            wire_format_name(LlmWireFormat::OpenaiResponses),
            "openai_responses"
        );
        assert_eq!(
            wire_format_name(LlmWireFormat::GeminiNative),
            "gemini_native"
        );
        assert_eq!(
            normalize_wire_format(Some("anthropic")),
            LlmWireFormat::AnthropicMessages
        );
        assert_eq!(normalize_wire_format(None), LlmWireFormat::OpenaiChat);
    }
}
