//! `session::search_context`: cross-session conversation search.
//!
//! Ported from `conversation-context-search.service.ts`. The Rust service has
//! no in-memory L1 snapshot inside a tool call, so this reads the persisted
//! `waw_session_memory` row (the Node path's `dataSource: "database"`).

use chrono::{DateTime, Utc};
use serde::Serialize;
use serde_json::Value;
use waw_contracts::llm::{LlmMessage, LlmUserContent, LlmUserContentPart};
use waw_contracts::session::{SessionAssistantBlock, SessionMessage, SessionMessageRole};
use waw_db::repos::sessions::{SessionMemoryRepository, SessionRepository, SessionRow};

const DEFAULT_LIMIT: usize = 30;
const MAX_LIMIT: usize = 100;
const DEFAULT_MAX_SESSIONS: usize = 50;
const MAX_SESSIONS: usize = 200;
const EXCERPT_LEN: usize = 320;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchSource {
    Ui,
    Llm,
    Both,
}

impl SearchSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ui => "ui",
            Self::Llm => "llm",
            Self::Both => "both",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MatchMode {
    All,
    Any,
}

impl MatchMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Any => "any",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SearchOptions {
    pub query: String,
    pub filter_notes: Option<String>,
    pub exclude: Option<String>,
    pub session_id: Option<String>,
    pub current_session_id: String,
    pub scope: Option<String>,
    pub include_archived: bool,
    pub source: Option<String>,
    pub roles: Option<Vec<String>>,
    pub match_mode: Option<String>,
    pub limit: Option<f64>,
    pub max_sessions: Option<f64>,
    pub since: Option<String>,
    pub until: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchHit {
    session_id: String,
    session_title: String,
    archived: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_id: Option<String>,
    role: String,
    excerpt: String,
    full_text_length: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    created_at: Option<String>,
    source: &'static str,
    score: i64,
    matched_terms: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchResult {
    query: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    filter_notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    exclude: Option<String>,
    match_mode: &'static str,
    source: &'static str,
    data_source: &'static str,
    sessions_scanned: usize,
    messages_scanned: usize,
    count: usize,
    hits: Vec<SearchHit>,
}

struct SearchableMessage {
    session_id: String,
    session_title: String,
    archived: bool,
    role: String,
    text: String,
    created_at: Option<String>,
    message_id: Option<String>,
    source: &'static str,
}

fn parse_terms(raw: &str) -> Vec<String> {
    raw.split_whitespace()
        .map(|term| term.trim().to_lowercase())
        .filter(|term| !term.is_empty())
        .collect()
}

fn normalize_roles(roles: &Option<Vec<String>>) -> Option<Vec<String>> {
    let roles = roles.as_ref()?;
    let out: Vec<String> = roles
        .iter()
        .map(|role| role.trim().to_lowercase())
        .filter(|role| !role.is_empty())
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn parse_time(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

fn within_range(iso: Option<&str>, since: Option<&str>, until: Option<&str>) -> bool {
    let Some(iso) = iso else {
        return true;
    };
    let Some(ts) = parse_time(iso) else {
        return true;
    };
    if let Some(since) = since {
        if let Some(since) = parse_time(since) {
            if ts < since {
                return false;
            }
        }
    }
    if let Some(until) = until {
        if let Some(until) = parse_time(until) {
            if ts > until {
                return false;
            }
        }
    }
    true
}

fn text_from_ui_message(message: &SessionMessage) -> String {
    let mut parts: Vec<String> = Vec::new();
    if !message.text.is_empty() {
        parts.push(message.text.clone());
    }
    for block in message.blocks.as_deref().unwrap_or_default() {
        match block {
            SessionAssistantBlock::Text { text } => {
                if !text.is_empty() {
                    parts.push(text.clone());
                }
            }
            SessionAssistantBlock::Thinking { text, .. } => {
                if !text.is_empty() {
                    parts.push(text.clone());
                }
            }
            SessionAssistantBlock::Tool { run } => {
                if !run.tool.is_empty() {
                    parts.push(run.tool.clone());
                }
                if let Some(result) = &run.result {
                    if let Ok(text) = serde_json::to_string(result) {
                        parts.push(text);
                    }
                }
            }
        }
    }
    parts.join("\n")
}

fn llm_user_text(content: &LlmUserContent) -> String {
    match content {
        LlmUserContent::Text(text) => text.clone(),
        LlmUserContent::Parts(parts) => parts
            .iter()
            .filter_map(|part| match part {
                LlmUserContentPart::Text { text } => Some(text.clone()),
                LlmUserContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

fn text_from_llm_message(message: &LlmMessage, index: usize) -> (String, String) {
    match message {
        LlmMessage::User { content } => ("user".to_owned(), llm_user_text(content)),
        LlmMessage::Tool { content, .. } => ("tool".to_owned(), content.clone()),
        LlmMessage::Assistant {
            content,
            tool_calls,
        } => {
            let mut parts: Vec<String> = Vec::new();
            if let Some(content) = content {
                if !content.is_empty() {
                    parts.push(content.clone());
                }
            }
            if let Some(calls) = tool_calls {
                if !calls.is_empty() {
                    parts.push(
                        calls
                            .iter()
                            .map(|call| {
                                format!("{}({})", call.function.name, call.function.arguments)
                            })
                            .collect::<Vec<_>>()
                            .join("\n"),
                    );
                }
            }
            let text = if parts.is_empty() {
                format!("[assistant#{index}]")
            } else {
                parts.join("\n")
            };
            ("assistant".to_owned(), text)
        }
    }
}

fn is_workflow_noise(text: &str, role: &str) -> bool {
    role == "user" && text.trim().starts_with("[workflow:")
}

fn score_text(
    text: &str,
    terms: &[String],
    phrase: &str,
    match_mode: MatchMode,
) -> (i64, Vec<String>) {
    let hay = text.to_lowercase();
    let matched: Vec<String> = terms
        .iter()
        .filter(|term| hay.contains(term.as_str()))
        .cloned()
        .collect();
    if match_mode == MatchMode::All && matched.len() < terms.len() {
        return (0, Vec::new());
    }
    if match_mode == MatchMode::Any && matched.is_empty() && !hay.contains(phrase) {
        return (0, Vec::new());
    }
    let mut score = matched.len() as i64 * 10;
    if !phrase.is_empty() && hay.contains(phrase) {
        score += 20;
    }
    (score, matched)
}

/// JavaScript's `String.prototype.length` counts UTF-16 code units.
fn js_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn js_slice(text: &str, max: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() <= max {
        return text.to_owned();
    }
    String::from_utf16_lossy(&units[..max])
}

fn excerpt(text: &str) -> String {
    let one_line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if js_len(&one_line) <= EXCERPT_LEN {
        return one_line;
    }
    format!("{}…", js_slice(&one_line, EXCERPT_LEN))
}

fn normalize_limit(value: Option<f64>, default: usize, max: usize) -> usize {
    let value = value.unwrap_or(default as f64);
    let value = if value.is_nan() || value == 0.0 {
        default as f64
    } else {
        value.floor()
    };
    (value as i64).clamp(1, max as i64) as usize
}

fn parse_enum<'a>(value: Option<&'a str>, allowed: &[&'a str]) -> Option<&'a str> {
    let value = value?.trim();
    allowed.iter().copied().find(|item| *item == value)
}

async fn resolve_sessions(
    sessions: &SessionRepository,
    user_id: &str,
    opts: &SearchOptions,
    max_sessions: usize,
) -> Result<Vec<SessionRow>, String> {
    if let Some(session_id) = &opts.session_id {
        return sessions
            .get(user_id, session_id)
            .await
            .map(|row| row.into_iter().collect())
            .map_err(|error| error.to_string());
    }
    if opts.scope.as_deref() == Some("current") {
        return sessions
            .get(user_id, &opts.current_session_id)
            .await
            .map(|row| row.into_iter().collect())
            .map_err(|error| error.to_string());
    }
    sessions
        .list(user_id, opts.include_archived)
        .await
        .map(|rows| rows.into_iter().take(max_sessions).collect())
        .map_err(|error| error.to_string())
}

async fn load_messages(
    memory: &SessionMemoryRepository,
    session: &SessionRow,
    user_id: &str,
) -> Result<(Vec<SessionMessage>, Vec<LlmMessage>), String> {
    let row = memory
        .get(&session.id, user_id)
        .await
        .map_err(|error| error.to_string())?;
    let Some(row) = row else {
        return Ok((Vec::new(), Vec::new()));
    };
    let ui: Vec<SessionMessage> = serde_json::from_value(row.ui_messages).unwrap_or_default();
    let llm: Vec<LlmMessage> = serde_json::from_value(row.llm_messages).unwrap_or_default();
    Ok((ui, llm))
}

/// Run the search and return the exact JSON body Node's tool returns.
pub async fn search(
    sessions: &SessionRepository,
    memory: &SessionMemoryRepository,
    user_id: &str,
    opts: &SearchOptions,
) -> Result<Value, String> {
    let query = opts.query.trim().to_owned();
    if query.is_empty() {
        return Err("query is required".to_owned());
    }
    let terms = parse_terms(&query);
    let exclude_terms = opts.exclude.as_deref().map(parse_terms).unwrap_or_default();
    let phrase = query.to_lowercase();
    let match_mode = match opts.match_mode.as_deref() {
        Some("all") => MatchMode::All,
        _ => MatchMode::Any,
    };
    let source = match opts.source.as_deref() {
        Some("ui") => SearchSource::Ui,
        Some("llm") => SearchSource::Llm,
        _ => SearchSource::Both,
    };
    let limit = normalize_limit(opts.limit, DEFAULT_LIMIT, MAX_LIMIT);
    let max_sessions = normalize_limit(opts.max_sessions, DEFAULT_MAX_SESSIONS, MAX_SESSIONS);
    let role_filter = normalize_roles(&opts.roles);

    let session_list = resolve_sessions(sessions, user_id, opts, max_sessions).await?;
    let mut messages: Vec<SearchableMessage> = Vec::new();
    let mut messages_scanned = 0usize;

    for session in &session_list {
        let (ui_messages, llm_messages) = load_messages(memory, session, user_id).await?;
        if matches!(source, SearchSource::Ui | SearchSource::Both) {
            for message in &ui_messages {
                let role = match message.role {
                    SessionMessageRole::User => "user",
                    SessionMessageRole::Assistant => "assistant",
                    SessionMessageRole::System => "system",
                };
                if is_workflow_noise(&message.text, role) {
                    continue;
                }
                if let Some(filter) = &role_filter {
                    if !filter.iter().any(|item| item == role) {
                        continue;
                    }
                }
                if !within_range(
                    Some(message.created_at.as_str()),
                    opts.since.as_deref(),
                    opts.until.as_deref(),
                ) {
                    continue;
                }
                messages_scanned += 1;
                messages.push(SearchableMessage {
                    session_id: session.id.clone(),
                    session_title: session.title.clone(),
                    archived: session.archived,
                    role: role.to_owned(),
                    text: text_from_ui_message(message),
                    created_at: Some(message.created_at.clone()),
                    message_id: Some(message.id.clone()),
                    source: "ui",
                });
            }
        }
        if matches!(source, SearchSource::Llm | SearchSource::Both) {
            for (index, message) in llm_messages.iter().enumerate() {
                let (role, text) = text_from_llm_message(message, index);
                if let Some(filter) = &role_filter {
                    if !filter.iter().any(|item| item == &role) {
                        continue;
                    }
                }
                messages_scanned += 1;
                messages.push(SearchableMessage {
                    session_id: session.id.clone(),
                    session_title: session.title.clone(),
                    archived: session.archived,
                    role,
                    text,
                    created_at: None,
                    message_id: None,
                    source: "llm",
                });
            }
        }
    }

    let mut hits: Vec<SearchHit> = Vec::new();
    for message in messages {
        let (score, matched) = score_text(&message.text, &terms, &phrase, match_mode);
        if score <= 0 {
            continue;
        }
        let hay = message.text.to_lowercase();
        if exclude_terms.iter().any(|term| hay.contains(term.as_str())) {
            continue;
        }
        let mut final_score = score;
        if message.session_title.to_lowercase().contains(&phrase) {
            final_score += 5;
        }
        hits.push(SearchHit {
            session_id: message.session_id,
            session_title: message.session_title,
            archived: message.archived,
            message_id: message.message_id,
            role: message.role,
            excerpt: excerpt(&message.text),
            full_text_length: js_len(&message.text),
            created_at: message.created_at,
            source: message.source,
            score: final_score,
            matched_terms: matched,
        });
    }

    hits.sort_by(|left, right| {
        right
            .score
            .cmp(&left.score)
            .then_with(|| right.created_at.cmp(&left.created_at))
    });

    let count = hits.len().min(limit);
    hits.truncate(limit);
    let result = SearchResult {
        query,
        filter_notes: opts.filter_notes.clone(),
        exclude: opts.exclude.clone(),
        match_mode: match_mode.as_str(),
        source: source.as_str(),
        data_source: "database",
        sessions_scanned: session_list.len(),
        messages_scanned,
        count,
        hits,
    };
    serde_json::to_value(result).map_err(|error| error.to_string())
}

/// Build options from the tool arguments (`sessionId` comes from the call
/// context when the model used `scope: current`).
pub fn options_from_args(args: &Value, current_session_id: &str) -> SearchOptions {
    SearchOptions {
        query: args
            .get("query")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        filter_notes: args
            .get("filterNotes")
            .and_then(Value::as_str)
            .map(str::to_owned),
        exclude: args
            .get("exclude")
            .and_then(Value::as_str)
            .map(str::to_owned),
        session_id: args
            .get("sessionId")
            .and_then(Value::as_str)
            .map(str::to_owned),
        current_session_id: current_session_id.to_owned(),
        scope: parse_enum(
            args.get("scope").and_then(Value::as_str),
            &["current", "all"],
        )
        .map(str::to_owned),
        include_archived: args
            .get("includeArchived")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        source: parse_enum(
            args.get("source").and_then(Value::as_str),
            &["ui", "llm", "both"],
        )
        .map(str::to_owned),
        roles: args.get("roles").and_then(Value::as_array).map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        }),
        match_mode: parse_enum(
            args.get("matchMode").and_then(Value::as_str),
            &["all", "any"],
        )
        .map(str::to_owned),
        limit: args.get("limit").and_then(Value::as_f64),
        max_sessions: args.get("maxSessions").and_then(Value::as_f64),
        since: args.get("since").and_then(Value::as_str).map(str::to_owned),
        until: args.get("until").and_then(Value::as_str).map(str::to_owned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn excerpt_uses_utf16_units_like_javascript() {
        let text = "a".repeat(400);
        let out = excerpt(&text);
        assert_eq!(out.chars().count(), 321);
        assert!(out.ends_with('…'));
    }

    #[test]
    fn match_mode_all_requires_every_term() {
        assert_eq!(
            score_text(
                "alpha beta",
                &parse_terms("alpha beta"),
                "alpha beta",
                MatchMode::All
            ),
            (40, vec!["alpha".into(), "beta".into()])
        );
        assert_eq!(
            score_text(
                "alpha",
                &parse_terms("alpha beta"),
                "alpha beta",
                MatchMode::All
            )
            .0,
            0
        );
    }

    #[test]
    fn workflow_noise_is_user_prefix_only() {
        assert!(is_workflow_noise(" [workflow:x] hi", "user"));
        assert!(!is_workflow_noise("[workflow:x] hi", "assistant"));
    }
}
