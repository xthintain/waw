//! `web::fetch` and `web::search`.
//!
//! `fetch` is one GET through the same curl line the TS tool builds; `search`
//! is the local SearXNG JSON endpoint through the same shell. `fetch` keeps the
//! status-first contract; `search` recreates the TS result shape (including the
//! no-results notice) without adding a TLS stack for a localhost service.

use serde_json::{json, Map, Value};
use std::env;
use std::path::Path;
use std::time::Duration;

use super::result::{arg_string, ToolResult};
use crate::shell::{self, Flavor};

const BODY_LIMIT: usize = 2000;
const STATUS_MARK: &str = "__HTTP_STATUS__:";
const MAX_OUTPUT: usize = 65_536;
const DEFAULT_SEARXNG: &str = "http://127.0.0.1:8888";

fn quote_for_platform(value: &str) -> String {
    // `web.ts` calls `shellQuote(value)` without a flavor, so it uses the
    // platform default even when WAW_SHELL_EXECUTABLE points elsewhere.
    shell::shell_quote(
        value,
        if cfg!(windows) {
            Flavor::Pwsh
        } else {
            Flavor::Posix
        },
    )
}

fn curl_binary() -> &'static str {
    if cfg!(windows) {
        "curl.exe"
    } else {
        "curl"
    }
}

fn status_and_body(raw: &str) -> (String, &str) {
    match raw.rfind(STATUS_MARK) {
        Some(at) => (
            raw[at + STATUS_MARK.len()..].trim().to_string(),
            raw[..at].strip_suffix('\n').unwrap_or(&raw[..at]),
        ),
        None => ("0".to_string(), raw),
    }
}

fn error_detail(run: &shell::ShellRun) -> Option<String> {
    let Some(code) = run.exit_code.filter(|code| *code != 0) else {
        return None;
    };
    let detail = if !run.stderr.trim().is_empty() {
        run.stderr.trim().to_string()
    } else if !run.stdout.trim().is_empty() {
        run.stdout.trim().to_string()
    } else {
        format!("exit {code}")
    };
    Some(detail)
}

pub fn fetch(args: &Value, workspace_root: &Path) -> ToolResult {
    let url = arg_string(args, "url").trim().to_string();
    if url.is_empty() {
        return ToolResult::error("url is required");
    }
    let command = format!(
        "{} -sS -L --max-time 30 -w '\\n{}%{{http_code}}' {}",
        curl_binary(),
        STATUS_MARK,
        quote_for_platform(&url)
    );
    let run = shell::run(
        &command,
        &workspace_root.to_string_lossy(),
        None,
        Duration::from_millis(35_000),
        MAX_OUTPUT,
    );
    if run.timed_out {
        return ToolResult::error("fetch failed: timeout");
    }
    if let Some(detail) = error_detail(&run) {
        return ToolResult::error(format!("fetch failed: {detail}"));
    }
    let (status, body) = status_and_body(&run.stdout);
    let body = shell::prefix_utf16(body, BODY_LIMIT);
    ToolResult::text(format!("{status}\n{body}"))
}

fn searxng_base() -> String {
    let raw = env::var("SEARXNG_URL").unwrap_or_default();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        DEFAULT_SEARXNG.to_string()
    } else {
        trimmed.strip_suffix('/').unwrap_or(trimmed).to_string()
    }
}

/// `encodeURIComponent`: UTF-8 bytes, uppercase hex, and the six characters JS
/// leaves unescaped.
pub(crate) fn encode_uri_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        let ch = *byte as char;
        if ch.is_ascii_alphanumeric()
            || matches!(ch, '-' | '_' | '.' | '!' | '~' | '*' | '\'' | '(' | ')')
        {
            out.push(ch);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn search_error(message: impl Into<String>) -> ToolResult {
    ToolResult::json_error(&json!({
        "error": format!("web_search 失败: {}", message.into()),
        "hint": "确认 searxng 已运行（SEARXNG_URL）"
    }))
}

fn result_row(title: &str, url: &str, content: Option<&str>) -> Value {
    let mut row = Map::new();
    row.insert("title".into(), json!(title));
    row.insert("url".into(), json!(url));
    if let Some(content) = content {
        row.insert("content".into(), json!(shell::prefix_utf16(content, 300)));
    }
    Value::Object(row)
}

pub fn search(args: &Value, _workspace_root: &Path) -> ToolResult {
    let query = arg_string(args, "query").trim().to_string();
    if query.is_empty() {
        return ToolResult::json_error(&json!({ "error": "query is required" }));
    }
    let limit = args
        .get("limit")
        .and_then(Value::as_f64)
        .unwrap_or(6.0)
        .clamp(1.0, 20.0) as usize;
    let language = match args.get("language").and_then(Value::as_str) {
        Some(value) => value.to_string(),
        None => "en".to_string(),
    };
    let url = format!(
        "{}/search?q={}&format=json&language={}",
        searxng_base(),
        encode_uri_component(&query),
        encode_uri_component(&language)
    );
    let command = format!(
        "{} -sS -L --max-time 30 -w '\\n{}%{{http_code}}' {}",
        curl_binary(),
        STATUS_MARK,
        quote_for_platform(&url)
    );
    let run = shell::run(
        &command,
        ".",
        None,
        Duration::from_millis(35_000),
        MAX_OUTPUT,
    );
    if run.cancelled {
        // `fetch` rejects with an AbortError; `web.ts` prints its message.
        return search_error("This operation was aborted");
    }
    if run.timed_out {
        return search_error("timeout");
    }
    if let Some(detail) = error_detail(&run) {
        return search_error(detail);
    }
    let (status, body) = status_and_body(&run.stdout);
    let status_code = status.parse::<u16>().unwrap_or(0);
    if !(200..300).contains(&status_code) {
        return search_error(format!("searxng http {status}"));
    }
    let parsed: Value = match serde_json::from_str(body) {
        Ok(value) => value,
        Err(err) => return search_error(err.to_string()),
    };
    let results = parsed
        .get("results")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let title = row.get("title").and_then(Value::as_str)?;
                    let url = row.get("url").and_then(Value::as_str)?;
                    if title.is_empty() || url.is_empty() {
                        return None;
                    }
                    let content = row
                        .get("content")
                        .and_then(Value::as_str)
                        .filter(|content| !content.is_empty());
                    Some(result_row(title, url, content))
                })
                .take(limit)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if results.is_empty() {
        return ToolResult::json(&json!({
            "query": query,
            "count": 0,
            "notice": "无结果，可尝试换关键词或英文"
        }));
    }
    let returned_query = parsed
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or(&query)
        .to_string();
    ToolResult::json(&json!({
        "query": returned_query,
        "count": results.len(),
        "results": results
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn requires_a_url() {
        let result = fetch(&json!({}), Path::new("."));
        assert_eq!(result.is_error, Some(true));
    }

    #[test]
    fn encodes_like_encode_uri_component() {
        assert_eq!(encode_uri_component("a b/中"), "a%20b%2F%E4%B8%AD");
        assert_eq!(encode_uri_component("a!~*'()"), "a!~*'()");
    }
}
