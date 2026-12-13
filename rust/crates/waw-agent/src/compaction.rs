//! Extractive context compaction, ported from Node's `context-compressor.ts`.
//!
//! Node compacts in place when a run crosses 90% of the model window. The
//! algorithm is deterministic and never calls a model: it keeps the most recent
//! `keep_recent` messages verbatim and folds everything older into one summary
//! message, carrying earlier summaries forward. If the result is still above
//! 90%, it moves the split forward (fewer recent messages) and finally clips the
//! summary itself, head and tail kept.

use waw_contracts::{LlmMessage, LlmUserContent, LlmUserContentPart};

/// Maximum tokens a compaction product may occupy.
pub const MAX_COMPRESS_TOKENS: u64 = 10_000;
/// Marker on a model-written summary message.
pub const SUMMARY_MARKER: &str = "[上下文压缩]";
/// Marker on an extractive fallback summary message.
pub const EXTRACTIVE_MARKER: &str = "[系统 — 上下文自动压缩]";
/// The window fraction at which a run compacts.
pub const HARD_LIMIT_RATIO: f64 = 0.9;
const EXTRACTIVE_BUDGET_RATIO: f64 = 0.1;
const EXTRACTIVE_MIN_TOKENS: u64 = 600;
const SUMMARY_CAP_RATIO: f64 = 0.25;

/// Characters kept from each side when folding one message.
pub const COMPACT_CLIP_USER_HEAD: usize = 600;
pub const COMPACT_CLIP_USER_TAIL: usize = 400;
pub const COMPACT_CLIP_ASSISTANT_HEAD: usize = 400;
pub const COMPACT_CLIP_ASSISTANT_TAIL: usize = 200;
pub const COMPACT_CLIP_ARGS_HEAD: usize = 400;
pub const COMPACT_CLIP_ARGS_TAIL: usize = 200;
pub const COMPACT_CLIP_RESULT_HEAD: usize = 300;
pub const COMPACT_CLIP_RESULT_TAIL: usize = 500;

/// Reminders supplied by the service for a compaction boundary.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CompactionOptions {
    /// AGENTS.md/CLAUDE.md text, inserted before the recent window.
    pub agents_md: Option<String>,
    /// Post-compact tool-calling reminder, inserted after the summary.
    pub system_reminder: Option<String>,
}

/// One compaction result.
#[derive(Debug, Clone, PartialEq)]
pub struct CompactionResult {
    pub messages: Vec<LlmMessage>,
    pub compressed: bool,
    pub estimated_tokens_before: u64,
    pub estimated_tokens_after: u64,
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3000..=0x303F
            | 0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0xAC00..=0xD7AF
            | 0xFF00..=0xFFEF
    )
}

/// CJK counts as roughly one token per character, everything else four per
/// token, matching the Node estimator.
pub fn estimate_tokens(text: &str) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let mut units = 0u64;
    let mut cjk = 0u64;
    for ch in text.chars() {
        let width = ch.len_utf16() as u64;
        units += width;
        if is_cjk(ch) {
            cjk += width;
        }
    }
    (cjk as f64 + (units - cjk) as f64 / 4.0).ceil() as u64
}

/// User-visible text of a message (text parts only), matching `llmUserText`.
pub fn user_text(content: &LlmUserContent) -> String {
    match content {
        LlmUserContent::Text(text) => text.clone(),
        LlmUserContent::Parts(parts) => parts
            .iter()
            .filter_map(|part| match part {
                LlmUserContentPart::Text { text } => Some(text.as_str()),
                LlmUserContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

fn image_tokens(parts: &[LlmUserContentPart]) -> u64 {
    parts
        .iter()
        .filter_map(|part| match part {
            LlmUserContentPart::ImageUrl { image_url } => {
                Some((image_url.url.len().min(24_000) as f64 / 4.0).ceil() as u64)
            }
            LlmUserContentPart::Text { .. } => None,
        })
        .sum()
}

/// Token estimate of a whole conversation.
pub fn estimate_message_tokens(messages: &[LlmMessage]) -> u64 {
    let mut tokens = 0u64;
    for message in messages {
        match message {
            LlmMessage::User { content } => {
                tokens += estimate_tokens(&user_text(content));
                if let LlmUserContent::Parts(parts) = content {
                    tokens += image_tokens(parts);
                }
            }
            LlmMessage::Tool { content, .. } => tokens += estimate_tokens(content),
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                tokens += estimate_tokens(content.as_deref().unwrap_or(""));
                if let Some(calls) = tool_calls {
                    tokens += estimate_tokens(&serde_json::to_string(calls).unwrap_or_default());
                }
            }
        }
    }
    tokens.max(1)
}

/// Keep head and tail, noting how many characters were omitted.
pub fn clip_around(text: &str, head: usize, tail: usize) -> String {
    let count = text.chars().count();
    if count <= head + tail + 24 {
        return text.to_owned();
    }
    let head_text: String = text.chars().take(head).collect();
    let tail_text: String = text
        .chars()
        .rev()
        .take(tail)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!(
        "{head_text} …[省略 {} 字符]… {tail_text}",
        count - head - tail
    )
}

fn short_tool_id(id: &str) -> String {
    id.chars().take(8).collect()
}

fn is_summary_message(message: &LlmMessage) -> bool {
    match message {
        LlmMessage::User { content } => {
            let text = user_text(content);
            text.starts_with(SUMMARY_MARKER) || text.starts_with(EXTRACTIVE_MARKER)
        }
        _ => false,
    }
}

fn strip_summary_marker(text: &str) -> &str {
    if !text.starts_with(SUMMARY_MARKER) && !text.starts_with(EXTRACTIVE_MARKER) {
        return text;
    }
    text.find('\n').map(|at| &text[at + 1..]).unwrap_or("")
}

fn extractive_budget(context_limit_tokens: u64) -> u64 {
    if context_limit_tokens == 0 {
        return 4_000;
    }
    ((context_limit_tokens as f64 * EXTRACTIVE_BUDGET_RATIO) as u64)
        .clamp(EXTRACTIVE_MIN_TOKENS, MAX_COMPRESS_TOKENS)
}

fn clip_at(text: &str, keep: usize) -> String {
    let head = (keep as f64 * 0.6).floor().max(1.0) as usize;
    let tail = keep.saturating_sub(head).max(1);
    let head_text: String = text.chars().take(head).collect();
    let tail_text: String = text
        .chars()
        .rev()
        .take(tail)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head_text}\n…[摘要截断]…\n{tail_text}")
}

fn clip_to_tokens(text: &str, max_tokens: u64) -> String {
    if max_tokens == 0 {
        return text.to_owned();
    }
    let tokens = estimate_tokens(text);
    if tokens <= max_tokens {
        return text.to_owned();
    }
    let count = text.chars().count() as u64;
    let mut keep = (count as f64 * (max_tokens as f64 / tokens as f64)).floor() as usize;
    keep = keep.max(40);
    let mut out = clip_at(text, keep);
    while estimate_tokens(&out) > max_tokens && keep > 20 {
        keep = (keep as f64 * 0.9).floor() as usize;
        out = clip_at(text, keep);
    }
    out
}

fn normalize_space(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extractive_line(message: &LlmMessage) -> Option<String> {
    match message {
        LlmMessage::User { content } => {
            let text = normalize_space(&user_text(content));
            if text.is_empty() {
                return None;
            }
            Some(format!(
                "用户: {}",
                clip_around(&text, COMPACT_CLIP_USER_HEAD, COMPACT_CLIP_USER_TAIL)
            ))
        }
        LlmMessage::Assistant {
            content,
            tool_calls,
        } => {
            let text = normalize_space(content.as_deref().unwrap_or(""));
            let mut parts = Vec::new();
            if !text.is_empty() {
                parts.push(format!(
                    "助手: {}",
                    clip_around(
                        &text,
                        COMPACT_CLIP_ASSISTANT_HEAD,
                        COMPACT_CLIP_ASSISTANT_TAIL
                    )
                ));
            }
            for call in tool_calls.iter().flatten() {
                let args = normalize_space(&call.function.arguments);
                parts.push(format!(
                    "工具调用({}): {} {}",
                    short_tool_id(&call.id),
                    call.function.name,
                    clip_around(&args, COMPACT_CLIP_ARGS_HEAD, COMPACT_CLIP_ARGS_TAIL)
                ));
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n"))
            }
        }
        LlmMessage::Tool {
            tool_call_id,
            content,
        } => {
            let text = normalize_space(content);
            Some(format!(
                "工具结果({}): {}",
                short_tool_id(tool_call_id),
                clip_around(&text, COMPACT_CLIP_RESULT_HEAD, COMPACT_CLIP_RESULT_TAIL)
            ))
        }
    }
}

/// Extract a summary from older messages. Earlier summaries pass through
/// verbatim; within budget, lines are admitted newest-first.
pub fn summarize_older_messages(older: &[LlmMessage], budget_tokens: u64) -> String {
    let budget = budget_tokens.max(200);
    let mut carried = Vec::new();
    for message in older {
        if !is_summary_message(message) {
            continue;
        }
        if let LlmMessage::User { content } = message {
            let text = strip_summary_marker(&user_text(content)).trim().to_owned();
            if !text.is_empty() {
                carried.push(text);
            }
        }
    }
    let mut used = estimate_tokens(&carried.join("\n"));
    let mut lines: Vec<String> = Vec::new();
    for message in older.iter().rev() {
        if is_summary_message(message) {
            continue;
        }
        let Some(line) = extractive_line(message) else {
            continue;
        };
        let cost = estimate_tokens(&line);
        if used + cost > budget && !lines.is_empty() {
            break;
        }
        used += cost;
        lines.insert(0, line);
    }
    carried.extend(lines);
    let joined = carried.join("\n");
    let trimmed = joined.trim();
    if trimmed.is_empty() {
        "（无可用摘要）".to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Compact `messages` if they exceed `threshold_tokens`.
pub fn compress_context_if_needed(
    messages: &[LlmMessage],
    threshold_tokens: u64,
    context_limit_tokens: u64,
    keep_recent_messages: usize,
    options: &CompactionOptions,
) -> CompactionResult {
    let before = estimate_message_tokens(messages);
    let keep_recent = keep_recent_messages.max(1);
    if before <= threshold_tokens || messages.len() <= keep_recent + 1 {
        return CompactionResult {
            messages: messages.to_vec(),
            compressed: false,
            estimated_tokens_before: before,
            estimated_tokens_after: before,
        };
    }
    let agents_md = options
        .agents_md
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let reminder = options
        .system_reminder
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty());
    let budget_tokens = extractive_budget(context_limit_tokens);

    let build = |keep: usize| -> Vec<LlmMessage> {
        let split = messages.len().saturating_sub(keep);
        let older = &messages[..split];
        let recent = &messages[split..];
        let summary = summarize_older_messages(older, budget_tokens);
        let mut built = Vec::with_capacity(recent.len() + 3);
        if let Some(text) = agents_md {
            built.push(LlmMessage::User {
                content: LlmUserContent::Text(text.to_owned()),
            });
        }
        built.extend_from_slice(recent);
        built.push(LlmMessage::User {
            content: LlmUserContent::Text(format!(
                "{EXTRACTIVE_MARKER}\n较早 {} 条消息已折叠为摘要（估算 {before} tokens > 阈值 {threshold_tokens}）。\n\n{summary}",
                older.len()
            )),
        });
        if let Some(text) = reminder {
            built.push(LlmMessage::User {
                content: LlmUserContent::Text(text.to_owned()),
            });
        }
        built
    };

    let hard_at = context_limit_tokens as f64 * HARD_LIMIT_RATIO;
    let mut effective_keep = keep_recent;
    let mut compressed = build(effective_keep);
    let mut after = estimate_message_tokens(&compressed);
    while after as f64 > hard_at && effective_keep > 1 {
        let next_keep = (effective_keep / 2).max(1);
        if next_keep == effective_keep {
            break;
        }
        effective_keep = next_keep;
        compressed = build(effective_keep);
        after = estimate_message_tokens(&compressed);
    }

    if after as f64 > hard_at {
        let cap = (context_limit_tokens as f64 * SUMMARY_CAP_RATIO) as u64;
        let cap = cap.max(200);
        let summary_index =
            usize::from(agents_md.is_some()) + messages.len().saturating_sub(effective_keep);
        if let Some(LlmMessage::User { content }) = compressed.get_mut(summary_index) {
            *content = LlmUserContent::Text(clip_to_tokens(&user_text(content), cap));
        }
        after = estimate_message_tokens(&compressed);
    }

    CompactionResult {
        messages: compressed,
        compressed: true,
        estimated_tokens_before: before,
        estimated_tokens_after: after,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(text: &str) -> LlmMessage {
        LlmMessage::User {
            content: LlmUserContent::Text(text.to_owned()),
        }
    }

    #[test]
    fn cjk_text_estimates_one_token_per_character() {
        assert_eq!(estimate_tokens("你好世界"), 4);
        assert_eq!(estimate_tokens("abcd"), 1);
        assert_eq!(estimate_tokens(""), 0);
    }

    #[test]
    fn short_conversations_are_not_compressed() {
        let messages = vec![user("hello"), user("world")];
        let result = compress_context_if_needed(&messages, 10_000, 128_000, 8, &Default::default());
        assert!(!result.compressed);
        assert_eq!(result.messages, messages);
    }

    #[test]
    fn compaction_keeps_recent_messages_and_writes_a_summary() {
        let mut messages = Vec::new();
        for index in 0..20 {
            messages.push(user(&format!("message {index} {}", "x".repeat(200))));
        }
        let result = compress_context_if_needed(&messages, 100, 4_000, 4, &Default::default());
        assert!(result.compressed);
        assert!(result.estimated_tokens_after < result.estimated_tokens_before);
        assert_eq!(result.messages.len(), 5);
        match &result.messages[4] {
            LlmMessage::User { content } => {
                assert!(user_text(content).starts_with(EXTRACTIVE_MARKER));
            }
            other => panic!("unexpected summary message: {other:?}"),
        }
    }

    #[test]
    fn earlier_summary_is_carried_forward() {
        let summary = LlmMessage::User {
            content: LlmUserContent::Text(format!("{SUMMARY_MARKER}\ncarried context")),
        };
        let older = vec![summary, user("fresh message")];
        let text = summarize_older_messages(&older, 1_000);
        assert!(text.contains("carried context"));
        assert!(text.contains("fresh message"));
    }
}
