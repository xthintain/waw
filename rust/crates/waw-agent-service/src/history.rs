//! `history_load`: paging older UI messages for the chat view.
//!
//! Mirrors `business/session/slim-ui-messages.ts` (window clamp, anchor paging,
//! tool-result slimming) and Node's `handleHistoryLoad`. Paging only decides
//! what goes on the wire; the persisted records stay authoritative.

use std::sync::Arc;

use serde_json::Value;

use waw_agent::EventSink;
use waw_contracts::{
    AgentStreamEvent as Event, CallToolResult, SessionAssistantBlock, SessionMessage,
    SessionToolRun, ToolContent,
};

use crate::agent::AgentRuntime;
use crate::api::AuthenticatedUser;
use crate::ws::string_field;

pub(crate) const DEFAULT_CHAT_HISTORY_WINDOW: usize = 60;
pub(crate) const DEFAULT_CHAT_HISTORY_PAGE: usize = 40;
pub(crate) const DEFAULT_CHAT_TOOL_RESULT_MAX_CHARS: usize = 2000;

/// Node `resolveHistoryWindow`: a missing or non-finite limit falls back to
/// `fallback`; otherwise floor and clamp to `1..=500`.
pub(crate) fn resolve_history_window_with(limit: Option<&Value>, fallback: usize) -> usize {
    let Some(value) = limit.and_then(Value::as_f64) else {
        return fallback;
    };
    if !value.is_finite() {
        return fallback;
    }
    (value.floor() as i64).clamp(1, 500) as usize
}

/// `history_load` pages backwards with the 40-message default.
pub(crate) fn resolve_history_window(limit: Option<&Value>) -> usize {
    resolve_history_window_with(limit, DEFAULT_CHAT_HISTORY_PAGE)
}

/// Node `sliceUiMessagesWindow`: the newest `window_size` messages plus whether
/// older ones were cut.
pub(crate) fn slice_ui_messages_window(
    all: Vec<SessionMessage>,
    window_size: usize,
) -> (Vec<SessionMessage>, bool, usize) {
    let total_count = all.len();
    if total_count <= window_size {
        return (all, false, total_count);
    }
    (all[total_count - window_size..].to_vec(), true, total_count)
}

/// Page strictly before the anchor, oldest→newest. An anchor at index 0 or a
/// missing anchor returns an empty page, matching Node's `idx <= 0`.
pub(crate) fn slice_ui_messages_before(
    all: &[SessionMessage],
    before_message_id: &str,
    page_size: usize,
) -> (Vec<SessionMessage>, bool) {
    let Some(index) = all
        .iter()
        .position(|message| message.id == before_message_id)
    else {
        return (Vec::new(), false);
    };
    if index == 0 {
        return (Vec::new(), false);
    }
    let start = index.saturating_sub(page_size);
    (all[start..index].to_vec(), start > 0)
}

/// Truncate tool results for the wire. JS counts and slices in UTF-16 code
/// units; this reproduces those counts and never splits a scalar value (a JS
/// slice could leave a lone surrogate, which is not valid UTF-8/Rust text).
pub(crate) fn slim_ui_messages_for_wire(
    messages: Vec<SessionMessage>,
    max_tool_chars: usize,
) -> Vec<SessionMessage> {
    messages
        .into_iter()
        .map(|mut message| {
            let Some(blocks) = message.blocks.take() else {
                return message;
            };
            message.blocks = Some(
                blocks
                    .into_iter()
                    .map(|block| slim_block(block, max_tool_chars))
                    .collect(),
            );
            message
        })
        .collect()
}

fn slim_block(block: SessionAssistantBlock, max_chars: usize) -> SessionAssistantBlock {
    match block {
        SessionAssistantBlock::Tool { run } => SessionAssistantBlock::Tool {
            run: slim_tool_run(run, max_chars),
        },
        other => other,
    }
}

fn slim_tool_run(mut run: SessionToolRun, max_chars: usize) -> SessionToolRun {
    let (result, truncated) = slim_tool_result(run.result.take(), max_chars);
    if !truncated {
        run.result = result;
        return run;
    }
    SessionToolRun {
        result,
        truncated: Some(true),
        ..run
    }
}

/// Node `slimToolResult`: parts share one `max_chars` budget; a part that
/// overflows is cut and its head is emitted as text followed by
/// `\n…(truncated)`; later parts are dropped.
fn slim_tool_result(
    result: Option<CallToolResult>,
    max_chars: usize,
) -> (Option<CallToolResult>, bool) {
    let Some(result) = result else {
        return (None, false);
    };
    let mut truncated = false;
    let mut used = 0usize;
    let mut content = Vec::new();
    for part in &result.content {
        // Text parts count their text; JSON parts count their serialization.
        let text = content_text(part);
        let length = utf16_len(&text);
        if used >= max_chars {
            truncated = true;
            continue;
        }
        if length + used > max_chars {
            let remain = max_chars.saturating_sub(used);
            content.push(ToolContent::Text {
                text: format!("{}\n…(truncated)", utf16_slice(&text, remain)),
            });
            truncated = true;
            break;
        }
        content.push(part.clone());
        used += length;
    }
    if !truncated {
        return (Some(result), false);
    }
    let content = if content.is_empty() {
        vec![ToolContent::Text {
            text: "…(truncated)".to_owned(),
        }]
    } else {
        content
    };
    (Some(CallToolResult { content, ..result }), true)
}

fn content_text(part: &ToolContent) -> String {
    match part {
        ToolContent::Text { text } => text.clone(),
        ToolContent::Json { json } => serde_json::to_string(json).unwrap_or_default(),
    }
}

pub(crate) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// First `max_units` UTF-16 code units that land on a scalar boundary.
pub(crate) fn utf16_slice(text: &str, max_units: usize) -> String {
    let mut units = 0usize;
    let mut end = 0usize;
    for (index, ch) in text.char_indices() {
        let width = ch.len_utf16();
        if units + width > max_units {
            break;
        }
        units += width;
        end = index + ch.len_utf8();
    }
    text[..end].to_owned()
}

/// Handle one `history_load` frame.
pub(crate) async fn handle_history_load(
    runtime: &Arc<AgentRuntime>,
    user: &AuthenticatedUser,
    sink: &Arc<dyn EventSink>,
    data: &Value,
) {
    let session_id = string_field(data, "sessionId");
    if session_id.is_empty() || session_id == "new" {
        sink.emit(Event::Error {
            message: "history_load requires session".to_owned(),
            request_id: String::new(),
        });
        return;
    }
    let _ = runtime.memory.hydrate(&session_id, &user.sub).await;
    if runtime
        .registry
        .active_run_for(&user.sub, &session_id)
        .is_none()
    {
        runtime
            .memory
            .finalize_stale_in_progress(&session_id, &user.sub);
    }
    let all = runtime.memory.get_ui_messages(&session_id, &user.sub);
    let page_size = resolve_history_window(data.get("limit"));
    let before_message_id = string_field(data, "beforeMessageId");
    let (page, has_more_older) = slice_ui_messages_before(&all, &before_message_id, page_size);
    sink.emit(Event::HistoryPage {
        session_id,
        messages: slim_ui_messages_for_wire(page, DEFAULT_CHAT_TOOL_RESULT_MAX_CHARS),
        has_more_older,
        before_message_id,
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use waw_contracts::{SessionMessageRole, SessionToolRunStatus, ThinkingStatus};

    fn message(id: &str) -> SessionMessage {
        SessionMessage {
            id: id.to_owned(),
            role: SessionMessageRole::User,
            text: id.to_owned(),
            created_at: "2026-12-13T00:00:00.000Z".to_owned(),
            attachments: None,
            blocks: None,
        }
    }

    fn tool_message(run: SessionToolRun) -> SessionMessage {
        SessionMessage {
            id: "m-tool".to_owned(),
            role: SessionMessageRole::Assistant,
            text: String::new(),
            created_at: "2026-12-13T00:00:00.000Z".to_owned(),
            attachments: None,
            blocks: Some(vec![SessionAssistantBlock::Tool { run }]),
        }
    }

    fn run_with(parts: Vec<ToolContent>) -> SessionToolRun {
        SessionToolRun {
            call_id: "c1".to_owned(),
            tool: "misc::echo".to_owned(),
            args: json!({}),
            status: SessionToolRunStatus::Success,
            result: Some(CallToolResult {
                content: parts,
                is_error: None,
                hooks: None,
            }),
            started_at: 1,
            finished_at: Some(2),
            truncated: None,
        }
    }

    #[test]
    fn history_window_clamps_like_node() {
        assert_eq!(resolve_history_window(None), 40);
        assert_eq!(resolve_history_window(Some(&json!(10))), 10);
        assert_eq!(resolve_history_window(Some(&json!(0))), 1);
        assert_eq!(resolve_history_window(Some(&json!(1000))), 500);
        assert_eq!(resolve_history_window(Some(&json!(2.9))), 2);
        assert_eq!(resolve_history_window(Some(&json!("x"))), 40);
    }

    #[test]
    fn pages_strictly_before_the_anchor() {
        let all = ["m1", "m2", "m3", "m4", "m5"].map(message).to_vec();
        let (page, more) = slice_ui_messages_before(&all, "m4", 2);
        assert_eq!(
            page.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
            vec!["m2", "m3"]
        );
        assert!(more);
        let (page, more) = slice_ui_messages_before(&all, "m2", 10);
        assert_eq!(page.len(), 1);
        assert!(!more);
        let (page, more) = slice_ui_messages_before(&all, "m1", 10);
        assert!(page.is_empty());
        assert!(!more);
        let (page, more) = slice_ui_messages_before(&all, "missing", 10);
        assert!(page.is_empty());
        assert!(!more);
    }

    #[test]
    fn short_results_are_unchanged() {
        let messages = vec![tool_message(run_with(vec![ToolContent::Text {
            text: "done".to_owned(),
        }]))];
        let slim = slim_ui_messages_for_wire(messages.clone(), 2000);
        assert_eq!(slim, messages);
    }

    #[test]
    fn long_text_results_truncate_with_the_node_suffix() {
        let text = "a".repeat(10);
        let slim = slim_ui_messages_for_wire(
            vec![tool_message(run_with(vec![ToolContent::Text {
                text: text.clone(),
            }]))],
            4,
        );
        let SessionAssistantBlock::Tool { run } = &slim[0].blocks.as_ref().unwrap()[0] else {
            panic!("tool block");
        };
        assert_eq!(run.truncated, Some(true));
        assert_eq!(
            run.result.as_ref().unwrap().content,
            vec![ToolContent::Text {
                text: "aaaa\n…(truncated)".to_owned()
            }]
        );
    }

    #[test]
    fn json_parts_use_their_serialized_length() {
        let run = run_with(vec![
            ToolContent::Json {
                json: json!({"a": "bbbb"}),
            },
            ToolContent::Text {
                text: "tail".to_owned(),
            },
        ]);
        let slim = slim_ui_messages_for_wire(vec![tool_message(run)], 10);
        let SessionAssistantBlock::Tool { run } = &slim[0].blocks.as_ref().unwrap()[0] else {
            panic!("tool block");
        };
        // `{"a":"bbbb"}` is 12 UTF-16 units, so it is cut at 10.
        assert_eq!(
            run.result.as_ref().unwrap().content,
            vec![ToolContent::Text {
                text: "{\"a\":\"bbbb\n…(truncated)".to_owned()
            }]
        );
        assert_eq!(run.truncated, Some(true));
    }

    #[test]
    fn cjk_counts_as_one_unit_and_is_never_split() {
        assert_eq!(utf16_len("工具结果"), 4);
        assert_eq!(utf16_slice("工具结果", 2), "工具");
        // Astral characters are two units; a boundary inside a pair stops early.
        assert_eq!(utf16_len("😀"), 2);
        assert_eq!(utf16_slice("😀x", 1), "");
        assert_eq!(utf16_slice("😀x", 2), "😀");
    }

    #[test]
    fn thinking_blocks_are_not_slimmed() {
        let message = SessionMessage {
            id: "m1".to_owned(),
            role: SessionMessageRole::Assistant,
            text: String::new(),
            created_at: "2026-12-13T00:00:00.000Z".to_owned(),
            attachments: None,
            blocks: Some(vec![SessionAssistantBlock::Thinking {
                id: "t1".to_owned(),
                text: "x".repeat(10),
                status: ThinkingStatus::Done,
                started_at: 1,
                finished_at: Some(2),
            }]),
        };
        assert_eq!(
            slim_ui_messages_for_wire(vec![message.clone()], 4),
            vec![message]
        );
    }
}
