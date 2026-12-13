//! History preparation applied before any wire request.
//!
//! Port of `flatten-tool-history.ts` + `strip-historical-images.ts`. Two
//! invariants from the TS implementation are load-bearing:
//!
//! 1. Only the tool round currently being executed keeps native
//!    `assistant.tool_calls` + `role:tool` messages. Older rounds are archived
//!    into a plain user message so upstream chat templates do not index every
//!    historical call slot.
//! 2. Images sent earlier in the conversation are stripped; only the latest
//!    image after the last completed assistant turn survives.
//!
//! The archive text (`[历史工具结果 · …]`) is user-visible to the model and must
//! stay byte-identical to the TS output.

use std::collections::{HashMap, HashSet};

use waw_contracts::llm::{LlmMessage, LlmToolCall, LlmUserContent, LlmUserContentPart};

const ARCHIVE_HEADER: &str = "[历史工具结果 · 非当前调用，勿当作助手正文复述]";

/// `prepareMessagesForWire`: flatten completed rounds, then strip old images.
pub fn prepare_messages_for_wire(messages: &[LlmMessage]) -> Vec<LlmMessage> {
    if messages.is_empty() {
        return Vec::new();
    }
    strip_historical_images(&flatten_tool_history(messages))
}

fn flatten_tool_history(messages: &[LlmMessage]) -> Vec<LlmMessage> {
    let last_idx = messages.len() - 1;
    let Some((last_call_id, _)) = tool_parts(&messages[last_idx]) else {
        return archive_completed_tool_rounds(messages);
    };
    if last_call_id.is_empty() {
        return archive_completed_tool_rounds(messages);
    }

    let assistant_idx = (0..last_idx).rev().find(|&index| {
        assistant_tool_calls(&messages[index])
            .is_some_and(|calls| calls.iter().any(|call| call.id == last_call_id))
    });
    let Some(assistant_idx) = assistant_idx else {
        return archive_completed_tool_rounds(messages);
    };

    let calls = assistant_tool_calls(&messages[assistant_idx]).unwrap_or(&[]);
    let Some(kept_call) = calls.iter().find(|call| call.id == last_call_id) else {
        return archive_completed_tool_rounds(messages);
    };
    let other_calls: Vec<LlmToolCall> = calls
        .iter()
        .filter(|call| call.id != last_call_id)
        .cloned()
        .collect();
    let other_ids: HashSet<&str> = other_calls.iter().map(|call| call.id.as_str()).collect();

    let mut other_tools = Vec::new();
    let mut extras = Vec::new();
    for message in &messages[assistant_idx + 1..last_idx] {
        match tool_parts(message) {
            Some((call_id, _)) if other_ids.contains(call_id) => other_tools.push(message.clone()),
            _ => extras.push(message.clone()),
        }
    }

    let mut head = archive_completed_tool_rounds(&messages[..assistant_idx]);
    if let Some(archived) = format_archived_round(Some(&other_calls), &other_tools) {
        head.push(user_text(archived));
    }
    head.extend(archive_completed_tool_rounds(&extras));

    let content = assistant_content(&messages[assistant_idx])
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    head.push(LlmMessage::Assistant {
        content,
        tool_calls: Some(vec![kept_call.clone()]),
    });
    head.push(messages[last_idx].clone());
    head
}

fn archive_completed_tool_rounds(messages: &[LlmMessage]) -> Vec<LlmMessage> {
    let mut out = Vec::new();
    let mut index = 0;
    while index < messages.len() {
        let message = &messages[index];
        match message {
            LlmMessage::User { .. } => {
                out.push(message.clone());
                index += 1;
            }
            LlmMessage::Tool { .. } => {
                if let Some(archived) = format_archived_round(None, std::slice::from_ref(message)) {
                    out.push(user_text(archived));
                }
                index += 1;
            }
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                let calls = tool_calls.as_deref().unwrap_or(&[]);
                if calls.is_empty() {
                    out.push(message.clone());
                    index += 1;
                    continue;
                }
                let mut tools = Vec::new();
                let mut next = index + 1;
                while next < messages.len() && matches!(messages[next], LlmMessage::Tool { .. }) {
                    tools.push(messages[next].clone());
                    next += 1;
                }
                let text = content
                    .as_deref()
                    .map(str::trim)
                    .filter(|text| !text.is_empty());
                if let Some(text) = text {
                    out.push(LlmMessage::Assistant {
                        content: Some(text.to_string()),
                        tool_calls: None,
                    });
                }
                if let Some(archived) = format_archived_round(Some(calls), &tools) {
                    out.push(user_text(archived));
                }
                index = next;
            }
        }
    }
    out
}

fn format_archived_round(calls: Option<&[LlmToolCall]>, tools: &[LlmMessage]) -> Option<String> {
    let by_id: HashMap<&str, &str> = tools.iter().filter_map(tool_parts).collect();
    let mut chunks = Vec::new();
    let mut seen = HashSet::new();
    for call in calls.unwrap_or(&[]) {
        seen.insert(call.id.as_str());
        chunks.push(format_archived_call(
            Some(&call.function.name),
            Some(&call.function.arguments),
            by_id.get(call.id.as_str()).copied(),
        ));
    }
    for message in tools {
        let Some((id, content)) = tool_parts(message) else {
            continue;
        };
        if seen.contains(id) {
            continue;
        }
        chunks.push(format_archived_call(None, None, Some(content)));
    }
    if chunks.is_empty() {
        None
    } else {
        Some(chunks.join("\n\n"))
    }
}

fn format_archived_call(name: Option<&str>, args: Option<&str>, output: Option<&str>) -> String {
    let mut lines = vec![ARCHIVE_HEADER.to_string()];
    if let Some(name) = name.filter(|name| !name.is_empty()) {
        lines.push(format!("name: {name}"));
    }
    let trimmed = args.map(str::trim).unwrap_or("");
    if !trimmed.is_empty() && trimmed != "{}" {
        lines.push(format!("arguments: {trimmed}"));
    }
    let output = output.filter(|text| !text.is_empty()).unwrap_or("(无返回)");
    lines.push(format!("output:\n{output}"));
    lines.join("\n")
}

fn user_text(text: String) -> LlmMessage {
    LlmMessage::User {
        content: LlmUserContent::Text(text),
    }
}

fn assistant_tool_calls(message: &LlmMessage) -> Option<&[LlmToolCall]> {
    match message {
        LlmMessage::Assistant { tool_calls, .. } => tool_calls.as_deref(),
        _ => None,
    }
}

fn assistant_content(message: &LlmMessage) -> Option<&str> {
    match message {
        LlmMessage::Assistant { content, .. } => content.as_deref(),
        _ => None,
    }
}

fn tool_parts(message: &LlmMessage) -> Option<(&str, &str)> {
    match message {
        LlmMessage::Tool {
            tool_call_id,
            content,
        } => Some((tool_call_id, content)),
        _ => None,
    }
}

fn is_completed_assistant(message: &LlmMessage) -> bool {
    match message {
        LlmMessage::Assistant { tool_calls, .. } => {
            tool_calls.as_ref().is_none_or(|calls| calls.is_empty())
        }
        _ => false,
    }
}

fn user_has_image(message: &LlmMessage) -> bool {
    matches!(
        message,
        LlmMessage::User {
            content: LlmUserContent::Parts(parts)
        } if parts.iter().any(|part| matches!(part, LlmUserContentPart::ImageUrl { .. }))
    )
}

fn without_images(message: &LlmMessage) -> Option<LlmMessage> {
    let LlmMessage::User { content } = message else {
        return Some(message.clone());
    };
    let LlmUserContent::Parts(parts) = content else {
        return Some(message.clone());
    };
    let texts: Vec<LlmUserContentPart> = parts
        .iter()
        .filter(|part| matches!(part, LlmUserContentPart::Text { .. }))
        .cloned()
        .collect();
    match texts.len() {
        0 => None,
        1 => {
            let text = match &texts[0] {
                LlmUserContentPart::Text { text } => text.clone(),
                _ => unreachable!("filtered to text parts"),
            };
            Some(LlmMessage::User {
                content: LlmUserContent::Text(text),
            })
        }
        _ => Some(LlmMessage::User {
            content: LlmUserContent::Parts(texts),
        }),
    }
}

/// Keep only the last image after the most recent completed assistant reply.
pub fn strip_historical_images(messages: &[LlmMessage]) -> Vec<LlmMessage> {
    let last_completed_assistant: Option<usize> = messages
        .iter()
        .enumerate()
        .rev()
        .find(|(_, message)| is_completed_assistant(message))
        .map(|(index, _)| index);
    let start = last_completed_assistant.map_or(0, |index| index + 1);
    let keep_image_at: Option<usize> = (start..messages.len())
        .rev()
        .find(|&index| user_has_image(&messages[index]));

    let mut out = Vec::with_capacity(messages.len());
    for (index, message) in messages.iter().enumerate() {
        let LlmMessage::User {
            content: LlmUserContent::Parts(parts),
        } = message
        else {
            out.push(message.clone());
            continue;
        };
        if Some(index) != keep_image_at {
            if let Some(stripped) = without_images(message) {
                out.push(stripped);
            }
            continue;
        }
        let texts: Vec<LlmUserContentPart> = parts
            .iter()
            .filter(|part| matches!(part, LlmUserContentPart::Text { .. }))
            .cloned()
            .collect();
        let last_image = parts
            .iter()
            .rfind(|part| matches!(part, LlmUserContentPart::ImageUrl { .. }))
            .cloned();
        let mut kept = texts;
        if let Some(image) = last_image {
            kept.push(image);
        }
        if !kept.is_empty() {
            out.push(LlmMessage::User {
                content: LlmUserContent::Parts(kept),
            });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use waw_contracts::llm::LlmImageUrl;

    fn user_text_message(text: &str) -> LlmMessage {
        user_text(text.to_string())
    }

    fn tool_call(id: &str, name: &str, args: &str) -> LlmToolCall {
        LlmToolCall {
            id: id.to_string(),
            tool_type: None,
            function: waw_contracts::llm::LlmFunctionCall {
                name: name.to_string(),
                arguments: args.to_string(),
            },
        }
    }

    #[test]
    fn only_the_open_tool_round_keeps_native_calls() {
        let messages = vec![
            user_text_message("first"),
            LlmMessage::Assistant {
                content: Some("running".into()),
                tool_calls: Some(vec![tool_call("c1", "echo", r#"{"a":1}"#)]),
            },
            LlmMessage::Tool {
                tool_call_id: "c1".into(),
                content: "ok".into(),
            },
            user_text_message("second"),
            LlmMessage::Assistant {
                content: None,
                tool_calls: Some(vec![tool_call("c2", "echo", r#"{"b":2}"#)]),
            },
            LlmMessage::Tool {
                tool_call_id: "c2".into(),
                content: "done".into(),
            },
        ];
        let prepared = prepare_messages_for_wire(&messages);
        assert_eq!(prepared.len(), 6);
        assert_eq!(prepared[2].clone(), user_text_message(
            "[历史工具结果 · 非当前调用，勿当作助手正文复述]\nname: echo\narguments: {\"a\":1}\noutput:\nok"
        ));
        assert_eq!(prepared[3], user_text_message("second"));
        match &prepared[4] {
            LlmMessage::Assistant { tool_calls, .. } => {
                assert_eq!(tool_calls.as_ref().unwrap()[0].id, "c2");
            }
            other => panic!("expected protocol assistant, got {other:?}"),
        }
        assert!(matches!(&prepared[5], LlmMessage::Tool { .. }));
    }

    #[test]
    fn archived_call_omits_empty_arguments_and_falls_back_for_no_output() {
        let messages = vec![
            LlmMessage::Assistant {
                content: None,
                tool_calls: Some(vec![tool_call("c1", "echo", "{}")]),
            },
            LlmMessage::Tool {
                tool_call_id: "c1".into(),
                content: String::new(),
            },
            user_text_message("next"),
        ];
        let prepared = prepare_messages_for_wire(&messages);
        assert_eq!(
            prepared[0],
            user_text_message(
                "[历史工具结果 · 非当前调用，勿当作助手正文复述]\nname: echo\noutput:\n(无返回)"
            )
        );
    }

    #[test]
    fn historical_images_are_stripped_except_the_latest() {
        let image = |url: &str| LlmUserContentPart::ImageUrl {
            image_url: LlmImageUrl {
                url: url.to_string(),
                detail: None,
            },
        };
        let messages = vec![
            LlmMessage::User {
                content: LlmUserContent::Parts(vec![
                    LlmUserContentPart::Text { text: "old".into() },
                    image("data:image/png;base64,AAA"),
                ]),
            },
            LlmMessage::Assistant {
                content: Some("done".into()),
                tool_calls: None,
            },
            LlmMessage::User {
                content: LlmUserContent::Parts(vec![
                    LlmUserContentPart::Text { text: "new".into() },
                    image("data:image/png;base64,BBB"),
                    image("data:image/png;base64,CCC"),
                ]),
            },
        ];
        let prepared = strip_historical_images(&messages);
        assert_eq!(prepared[0], user_text_message("old"));
        let LlmMessage::User {
            content: LlmUserContent::Parts(parts),
        } = &prepared[2]
        else {
            panic!("kept message should stay a parts array");
        };
        let serialized = serde_json::to_value(parts).unwrap();
        assert_eq!(serialized.as_array().unwrap().len(), 2);
        assert_eq!(
            serialized[1]["image_url"]["url"],
            json!("data:image/png;base64,CCC")
        );
    }
}
