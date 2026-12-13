//! Anthropic Messages request construction.
//!
//! Port of the body half of `packages/llm-compat/src/wire/anthropic-messages.ts`:
//!
//! - user/assistant/tool messages translate into Anthropic content blocks;
//!   sibling `tool_result` blocks are merged into one user message;
//! - tools are strict and function names are encoded to the wire-safe pattern;
//! - `max_tokens` is the provider maximum because the protocol has no
//!   “unlimited” value.

use serde_json::{json, Map, Value};
use waw_contracts::llm::{LlmMessage, LlmUserContent, LlmUserContentPart, LlmWireFormat};

use crate::error::LlmError;
use crate::messages::prepare_messages_for_wire;
use crate::reasoning::{apply_reasoning_to_body, apply_sampling_to_body, ReasoningContext};
use crate::tools::{
    infer_tool_choice, strict_tool_parameters, to_anthropic_tool_choice,
    wire_tool_name_map_from_context, WireToolNameMap,
};
use crate::types::{LlmRequest, ProviderProfile, MAX_OUTPUT_TOKENS};

/// Body plus the canonical↔wire name map the parser needs to decode calls.
pub struct PreparedAnthropicRequest {
    pub body: Value,
    pub names: WireToolNameMap,
}

/// Build the Messages request body (names map discarded).
pub fn build_anthropic_body(
    profile: &ProviderProfile,
    request: &LlmRequest,
) -> Result<Value, LlmError> {
    Ok(build_anthropic_request(profile, request)?.body)
}

pub fn build_anthropic_request(
    profile: &ProviderProfile,
    request: &LlmRequest,
) -> Result<PreparedAnthropicRequest, LlmError> {
    let outbound = prepare_messages_for_wire(&request.messages);
    let mut names = wire_tool_name_map_from_context(&request.tools, &request.messages);
    let messages = build_messages(&outbound, &mut names)?;

    let mut body = Map::new();
    body.insert("model".to_string(), json!(profile.model));
    body.insert("max_tokens".to_string(), json!(MAX_OUTPUT_TOKENS));
    body.insert("stream".to_string(), json!(true));
    body.insert("messages".to_string(), Value::Array(messages));
    if let Some(system) = request
        .system_prompt
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        body.insert("system".to_string(), json!(system));
    }

    if !request.tools.is_empty() {
        let tools: Vec<Value> = request
            .tools
            .iter()
            .map(|tool| {
                let mut encoded = Map::new();
                encoded.insert("name".to_string(), json!(names.encode(&tool.name)));
                if let Some(description) = &tool.description {
                    encoded.insert("description".to_string(), json!(description));
                }
                encoded.insert(
                    "input_schema".to_string(),
                    strict_tool_parameters(&tool.parameters),
                );
                encoded.insert("strict".to_string(), json!(true));
                Value::Object(encoded)
            })
            .collect();
        body.insert("tools".to_string(), Value::Array(tools));
        let choice = request
            .tool_choice
            .unwrap_or_else(|| infer_tool_choice(&outbound, &request.tools));
        body.insert("tool_choice".to_string(), to_anthropic_tool_choice(choice));
    }

    let context = ReasoningContext {
        wire_format: LlmWireFormat::AnthropicMessages,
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
    Ok(PreparedAnthropicRequest {
        body: Value::Object(body),
        names,
    })
}

fn build_messages(
    messages: &[LlmMessage],
    names: &mut WireToolNameMap,
) -> Result<Vec<Value>, LlmError> {
    let mut out: Vec<Value> = Vec::new();
    for message in messages {
        match message {
            LlmMessage::User { content } => {
                out.push(json!({"role": "user", "content": to_user_content(content)}));
            }
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                let mut blocks: Vec<Value> = Vec::new();
                if let Some(text) = content.as_deref().filter(|text| !text.is_empty()) {
                    blocks.push(json!({"type": "text", "text": text}));
                }
                for call in tool_calls.as_deref().unwrap_or(&[]) {
                    blocks.push(json!({
                        "type": "tool_use",
                        "id": call.id,
                        "name": names.encode(&call.function.name),
                        "input": safe_parse_args(&call.function.arguments),
                    }));
                }
                if blocks.is_empty() {
                    blocks.push(json!({"type": "text", "text": ""}));
                }
                out.push(json!({"role": "assistant", "content": blocks}));
            }
            LlmMessage::Tool {
                tool_call_id,
                content,
            } => {
                if tool_call_id.is_empty() {
                    return Err(LlmError::config(
                        "anthropic wire: tool message missing tool_call_id",
                    ));
                }
                let block = json!({
                    "type": "tool_result",
                    "tool_use_id": tool_call_id,
                    "content": content,
                });
                if let Some(last) = out.last_mut() {
                    if last.get("role").and_then(Value::as_str) == Some("user") {
                        if let Some(Value::Array(blocks)) = last.get_mut("content") {
                            if is_tool_result_only(blocks) {
                                blocks.push(block);
                                continue;
                            }
                        }
                    }
                }
                out.push(json!({"role": "user", "content": [block]}));
            }
        }
    }
    Ok(out)
}

fn is_tool_result_only(blocks: &[Value]) -> bool {
    !blocks.is_empty()
        && blocks
            .iter()
            .all(|block| block.get("type").and_then(Value::as_str) == Some("tool_result"))
}

fn to_user_content(content: &LlmUserContent) -> Value {
    match content {
        LlmUserContent::Text(text) => json!(text),
        LlmUserContent::Parts(parts) => Value::Array(
            parts
                .iter()
                .map(|part| match part {
                    LlmUserContentPart::Text { text } => json!({"type": "text", "text": text}),
                    LlmUserContentPart::ImageUrl { image_url } => image_content(&image_url.url),
                })
                .collect(),
        ),
    }
}

fn image_content(url: &str) -> Value {
    if let Some(rest) = url.strip_prefix("data:") {
        if let Some((media_type, data)) = rest.split_once(";base64,") {
            let media_ok = media_type.strip_prefix("image/").is_some_and(|suffix| {
                !suffix.is_empty()
                    && suffix
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
            });
            if media_ok && !data.is_empty() {
                return json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": media_type,
                        "data": data,
                    },
                });
            }
        }
    }
    json!({"type": "image", "source": {"type": "url", "url": url}})
}

fn safe_parse_args(args: &str) -> Value {
    if args.is_empty() {
        return json!({});
    }
    serde_json::from_str(args).unwrap_or_else(|_| json!({"_raw": args}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use waw_contracts::llm::LlmFunctionCall;

    fn profile() -> ProviderProfile {
        ProviderProfile::new(
            "p",
            "n",
            "https://api.anthropic.com",
            "claude-x",
            LlmWireFormat::AnthropicMessages,
            waw_contracts::llm::LlmAuthStrategy::Anthropic,
        )
    }

    #[test]
    fn body_uses_max_tokens_and_strict_tools() {
        let request = LlmRequest {
            messages: vec![LlmMessage::User {
                content: LlmUserContent::Text("hi".into()),
            }],
            system_prompt: Some(" system ".into()),
            tools: vec![crate::types::OpenAiTool::new(
                "shell::exec",
                json!({"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]}),
            )],
            ..LlmRequest::default()
        };
        let body = build_anthropic_body(&profile(), &request).unwrap();
        assert_eq!(body["max_tokens"], json!(MAX_OUTPUT_TOKENS));
        assert_eq!(body["stream"], json!(true));
        assert_eq!(body["system"], json!("system"));
        assert_eq!(body["tools"][0]["name"], json!("shell-exec"));
        assert_eq!(body["tools"][0]["strict"], json!(true));
        assert_eq!(body["tool_choice"], json!({"type": "auto"}));
    }

    #[test]
    fn open_tool_round_becomes_tool_use_and_tool_result_blocks() {
        let call = waw_contracts::llm::LlmToolCall {
            id: "toolu_1".into(),
            tool_type: None,
            function: LlmFunctionCall {
                name: "shell::exec".into(),
                arguments: r#"{"command":"ls"}"#.into(),
            },
        };
        let request = LlmRequest {
            messages: vec![
                LlmMessage::User {
                    content: LlmUserContent::Text("go".into()),
                },
                LlmMessage::Assistant {
                    content: Some("running".into()),
                    tool_calls: Some(vec![call]),
                },
                LlmMessage::Tool {
                    tool_call_id: "toolu_1".into(),
                    content: "ok".into(),
                },
            ],
            ..LlmRequest::default()
        };
        let body = build_anthropic_body(&profile(), &request).unwrap();
        let messages = body["messages"].as_array().unwrap();
        assert_eq!(messages[1]["role"], json!("assistant"));
        assert_eq!(
            messages[1]["content"][0],
            json!({"type": "text", "text": "running"})
        );
        assert_eq!(messages[1]["content"][1]["type"], json!("tool_use"));
        assert_eq!(messages[1]["content"][1]["name"], json!("shell-exec"));
        assert_eq!(messages[1]["content"][1]["input"], json!({"command": "ls"}));
        let last = messages.last().unwrap();
        assert_eq!(last["role"], json!("user"));
        assert_eq!(last["content"][0]["type"], json!("tool_result"));
        assert_eq!(last["content"][0]["tool_use_id"], json!("toolu_1"));
    }

    #[test]
    fn sibling_tool_results_merge_into_one_user_message() {
        // The flatten step normally leaves only the open call, but the body
        // builder must still merge consecutive results (TS `isToolResultOnlyContent`).
        let messages = vec![
            LlmMessage::Tool {
                tool_call_id: "toolu_1".into(),
                content: "ok".into(),
            },
            LlmMessage::Tool {
                tool_call_id: "toolu_2".into(),
                content: "also".into(),
            },
        ];
        let mut names = WireToolNameMap::default();
        let built = build_messages(&messages, &mut names).unwrap();
        assert_eq!(built.len(), 1);
        assert_eq!(built[0]["role"], json!("user"));
        assert_eq!(built[0]["content"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn data_url_images_become_base64_sources() {
        let request = LlmRequest {
            messages: vec![LlmMessage::User {
                content: LlmUserContent::Parts(vec![
                    LlmUserContentPart::Text {
                        text: "look".into(),
                    },
                    LlmUserContentPart::ImageUrl {
                        image_url: waw_contracts::llm::LlmImageUrl {
                            url: "data:image/png;base64,AAA".into(),
                            detail: None,
                        },
                    },
                ]),
            }],
            ..LlmRequest::default()
        };
        let body = build_anthropic_body(&profile(), &request).unwrap();
        assert_eq!(
            body["messages"][0]["content"][1],
            json!({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "AAA"}})
        );
    }

    #[test]
    fn missing_tool_call_id_is_a_config_error() {
        let messages = vec![LlmMessage::Tool {
            tool_call_id: String::new(),
            content: "x".into(),
        }];
        let mut names = WireToolNameMap::default();
        let err = build_messages(&messages, &mut names).unwrap_err();
        assert_eq!(
            err.to_string(),
            "anthropic wire: tool message missing tool_call_id"
        );
    }
}
