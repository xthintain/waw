//! UI block state effects, ported from
//! `services/agent-service/src/business/ui-message-blocks.ts`.
//!
//! These are pure functions over [`SessionAssistantBlock`]; the run pipeline
//! calls them under its state lock before any event is handed to a sink, so a
//! reconnect snapshot always describes exactly what has been committed to the
//! transcript so far.
//!
//! Deliberate gaps (documented in the crate root): markdown normalization,
//! partial tool-JSON trimming, and block sanitization are presentation polish
//! applied at the host boundary, not identity semantics.

use waw_contracts::{
    CallToolResult, SessionAssistantBlock, SessionToolRun, SessionToolRunStatus, ThinkingStatus,
    ToolContent,
};

/// Replacement result written when a run ends with a tool block still running.
pub const INTERRUPTED_TOOL_TEXT: &str = "[工具调用已随对话结束/中断而终止，未返回结果]";

/// Append streamed answer text: close open thinking, merge into the trailing
/// text block (or start one).
pub fn apply_token(blocks: &mut Vec<SessionAssistantBlock>, chunk: &str, now_ms: u64) {
    if chunk.is_empty() {
        return;
    }
    close_open_thinking(blocks, now_ms);
    match blocks.last_mut() {
        Some(SessionAssistantBlock::Text { text }) => text.push_str(chunk),
        _ => blocks.push(SessionAssistantBlock::Text {
            text: chunk.to_string(),
        }),
    }
}

/// Append streamed thinking text. Keeps the trailing thinking block open and
/// closes any earlier one; a whitespace-only chunk never opens a block.
pub fn apply_thinking(blocks: &mut Vec<SessionAssistantBlock>, id: &str, chunk: &str, now_ms: u64) {
    if chunk.is_empty() {
        return;
    }
    let last_index = blocks.len().checked_sub(1);
    for (index, block) in blocks.iter_mut().enumerate() {
        if let SessionAssistantBlock::Thinking {
            status,
            finished_at,
            ..
        } = block
        {
            if *status == ThinkingStatus::Streaming && Some(index) != last_index {
                *status = ThinkingStatus::Done;
                if finished_at.is_none() {
                    *finished_at = Some(to_millis(now_ms));
                }
            }
        }
    }
    if let Some(SessionAssistantBlock::Thinking { status, text, .. }) = blocks.last_mut() {
        if *status == ThinkingStatus::Streaming {
            text.push_str(chunk);
            return;
        }
    }
    if chunk.trim().is_empty() {
        return;
    }
    blocks.push(SessionAssistantBlock::Thinking {
        id: id.to_string(),
        text: chunk.to_string(),
        status: ThinkingStatus::Streaming,
        started_at: to_millis(now_ms),
        finished_at: None,
    });
}

/// Start a tool block. The `session` binding sentinel never reaches this
/// function (the pipeline sends it as a direct event).
pub fn apply_tool_call(
    blocks: &mut Vec<SessionAssistantBlock>,
    call_id: &str,
    tool: &str,
    args: &serde_json::Value,
    now_ms: u64,
) {
    close_open_thinking(blocks, now_ms);
    blocks.push(SessionAssistantBlock::Tool {
        run: SessionToolRun {
            call_id: call_id.to_string(),
            tool: tool.to_string(),
            args: args.clone(),
            status: SessionToolRunStatus::Running,
            result: None,
            started_at: to_millis(now_ms),
            finished_at: None,
            truncated: None,
        },
    });
}

/// Settle every tool block carrying `call_id` (Node maps all matches).
pub fn apply_tool_result(
    blocks: &mut [SessionAssistantBlock],
    call_id: &str,
    result: &CallToolResult,
    now_ms: u64,
) {
    for block in blocks.iter_mut() {
        if let SessionAssistantBlock::Tool { run } = block {
            if run.call_id == call_id {
                run.status = if result.is_error == Some(true) {
                    SessionToolRunStatus::Error
                } else {
                    SessionToolRunStatus::Success
                };
                run.result = Some(result.clone());
                run.finished_at = Some(to_millis(now_ms));
            }
        }
    }
}

/// Retract the tail of the transcript after a failed model attempt.
///
/// Counts are UTF-16 code units, matching JS `String.length`. Node's `slice`
/// can leave half a surrogate pair; Rust strings cannot, so a count that would
/// split a scalar drops the whole scalar instead (the trace never contains a
/// replacement character, at the cost of retracting up to one unit more).
pub fn apply_retract(blocks: &mut Vec<SessionAssistantBlock>, drop_text: u64, drop_thinking: u64) {
    let mut text_left = drop_text;
    let mut thinking_left = drop_thinking;
    if text_left == 0 && thinking_left == 0 {
        return;
    }
    let mut index = blocks.len();
    while index > 0 && (text_left > 0 || thinking_left > 0) {
        index -= 1;
        match &blocks[index] {
            SessionAssistantBlock::Text { text } if text_left > 0 => {
                let len = utf16_len(text) as u64;
                if len <= text_left {
                    text_left -= len;
                    blocks.remove(index);
                } else {
                    if let SessionAssistantBlock::Text { text } = &mut blocks[index] {
                        *text = truncate_utf16(text, len - text_left);
                    }
                    text_left = 0;
                }
            }
            SessionAssistantBlock::Thinking { text, .. } if thinking_left > 0 => {
                let len = utf16_len(text) as u64;
                if len <= thinking_left {
                    thinking_left -= len;
                    blocks.remove(index);
                } else {
                    if let SessionAssistantBlock::Thinking { text, .. } = &mut blocks[index] {
                        *text = truncate_utf16(text, len - thinking_left);
                    }
                    thinking_left = 0;
                }
            }
            _ => {}
        }
    }
}

/// Close the transcript at the end of a run: thinking stops streaming, and a
/// tool that never produced a result is settled as an error.
pub fn finalize_blocks(blocks: &mut [SessionAssistantBlock], now_ms: u64) {
    for block in blocks.iter_mut() {
        match block {
            SessionAssistantBlock::Thinking {
                status,
                finished_at,
                ..
            } if *status == ThinkingStatus::Streaming => {
                *status = ThinkingStatus::Done;
                if finished_at.is_none() {
                    *finished_at = Some(to_millis(now_ms));
                }
            }
            SessionAssistantBlock::Tool { run } if run.status == SessionToolRunStatus::Running => {
                run.status = SessionToolRunStatus::Error;
                run.result = Some(CallToolResult {
                    content: vec![ToolContent::Text {
                        text: INTERRUPTED_TOOL_TEXT.to_string(),
                    }],
                    is_error: Some(true),
                    hooks: None,
                });
                run.finished_at = Some(to_millis(now_ms));
            }
            _ => {}
        }
    }
}

/// Concatenated text of the text blocks (Node `textFromUiBlocks`).
pub fn text_of(blocks: &[SessionAssistantBlock]) -> String {
    blocks
        .iter()
        .filter_map(|block| match block {
            SessionAssistantBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Keep at most `max_units` UTF-16 code units from the start of `text`.
pub fn truncate_utf16(text: &str, max_units: u64) -> String {
    let mut units = 0u64;
    let mut end = text.len();
    for (index, character) in text.char_indices() {
        let width = character.len_utf16() as u64;
        if units + width > max_units {
            end = index;
            break;
        }
        units += width;
    }
    text[..end].to_string()
}

fn close_open_thinking(blocks: &mut [SessionAssistantBlock], now_ms: u64) {
    for block in blocks.iter_mut() {
        if let SessionAssistantBlock::Thinking {
            status,
            finished_at,
            ..
        } = block
        {
            if *status == ThinkingStatus::Streaming {
                *status = ThinkingStatus::Done;
                if finished_at.is_none() {
                    *finished_at = Some(to_millis(now_ms));
                }
            }
        }
    }
}

fn to_millis(now_ms: u64) -> i64 {
    i64::try_from(now_ms).unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn blocks() -> Vec<SessionAssistantBlock> {
        Vec::new()
    }

    #[test]
    fn tokens_merge_and_close_thinking() {
        let mut blocks = blocks();
        apply_thinking(&mut blocks, "t1", "plan", 10);
        apply_token(&mut blocks, "hel", 20);
        apply_token(&mut blocks, "lo", 21);
        assert_eq!(blocks.len(), 2);
        match &blocks[0] {
            SessionAssistantBlock::Thinking { status, text, .. } => {
                assert_eq!(*status, ThinkingStatus::Done);
                assert_eq!(text, "plan");
            }
            other => panic!("unexpected block {other:?}"),
        }
        assert_eq!(text_of(&blocks), "hello");
    }

    #[test]
    fn whitespace_thinking_never_opens_a_block() {
        let mut blocks = blocks();
        apply_thinking(&mut blocks, "t1", "\n", 10);
        assert!(blocks.is_empty());
        apply_thinking(&mut blocks, "t2", "x", 11);
        apply_thinking(&mut blocks, "t3", " \n", 12);
        match &blocks[0] {
            SessionAssistantBlock::Thinking { text, .. } => assert_eq!(text, "x \n"),
            other => panic!("unexpected block {other:?}"),
        }
    }

    #[test]
    fn tool_result_settles_matching_blocks() {
        let mut blocks = blocks();
        apply_tool_call(&mut blocks, "c1", "shell::exec", &json!({"cmd":"ls"}), 5);
        let result = CallToolResult {
            content: vec![ToolContent::Text {
                text: "ok".to_string(),
            }],
            is_error: None,
            hooks: None,
        };
        apply_tool_result(&mut blocks, "c1", &result, 6);
        match &blocks[0] {
            SessionAssistantBlock::Tool { run } => {
                assert_eq!(run.status, SessionToolRunStatus::Success);
                assert_eq!(run.finished_at, Some(6));
                assert_eq!(run.result.as_ref(), Some(&result));
            }
            other => panic!("unexpected block {other:?}"),
        }
    }

    #[test]
    fn retract_trims_from_the_tail_and_removes_empty_blocks() {
        let mut blocks = blocks();
        apply_token(&mut blocks, "hello world", 1);
        apply_retract(&mut blocks, 6, 0);
        assert_eq!(text_of(&blocks), "hello");
        apply_retract(&mut blocks, 100, 0);
        assert!(blocks.is_empty());
    }

    #[test]
    fn retract_does_not_split_a_surrogate_pair() {
        // U+1F600 is two UTF-16 units. Dropping one unit cannot produce half a
        // scalar, so the whole scalar is dropped (one unit more than asked).
        let mut blocks = blocks();
        apply_token(&mut blocks, "a😀", 1);
        apply_retract(&mut blocks, 1, 0);
        assert_eq!(text_of(&blocks), "a");
    }

    #[test]
    fn finalize_marks_running_tools_as_interrupted() {
        let mut blocks = blocks();
        apply_tool_call(&mut blocks, "c1", "shell::exec", &json!({}), 5);
        finalize_blocks(&mut blocks, 9);
        match &blocks[0] {
            SessionAssistantBlock::Tool { run } => {
                assert_eq!(run.status, SessionToolRunStatus::Error);
                assert_eq!(run.finished_at, Some(9));
            }
            other => panic!("unexpected block {other:?}"),
        }
    }

    #[test]
    fn utf16_helpers_match_js_lengths() {
        assert_eq!(utf16_len("abc"), 3);
        assert_eq!(utf16_len("😀"), 2);
        assert_eq!(truncate_utf16("a😀b", 3), "a😀");
        assert_eq!(truncate_utf16("a😀b", 2), "a");
    }
}
