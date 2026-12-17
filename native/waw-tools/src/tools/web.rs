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

fn allow_private_fetch() -> bool {
    env::var("WAW_ALLOW_PRIVATE_FETCH")
        .map(|v| v == "1")
        .unwrap_or(false)
}

fn parse_ipv4_part(part: &str) -> Option<u64> {
    if part.is_empty() {
        return None;
    }
    if let Some(hex) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        if hex.is_empty() || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        return u64::from_str_radix(hex, 16).ok();
    }
    if part.len() > 1 && part.starts_with('0') {
        if !part.chars().all(|c| matches!(c, '0'..='7')) {
            return None;
        }
        return u64::from_str_radix(&part[1..], 8).ok();
    }
    if !part.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    part.parse::<u64>().ok()
}

fn parse_loose_ipv4(host: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut parsed = Vec::with_capacity(parts.len());
    for part in &parts {
        parsed.push(parse_ipv4_part(part)?);
    }
    let mut value: u64 = 0;
    let n = parsed.len();
    for (i, part) in parsed.iter().enumerate() {
        if i < n - 1 {
            if *part > 255 {
                return None;
            }
            value = value * 256 + *part;
        } else {
            let bits = 8 * (5 - n);
            let limit = 1u64 << bits;
            if *part >= limit {
                return None;
            }
            value = value * limit + *part;
        }
    }
    let value = value as u32;
    Some([
        ((value >> 24) & 0xff) as u8,
        ((value >> 16) & 0xff) as u8,
        ((value >> 8) & 0xff) as u8,
        (value & 0xff) as u8,
    ])
}

fn parse_strict_ipv4(text: &str) -> Option<[u8; 4]> {
    let parts: Vec<&str> = text.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut out = [0u8; 4];
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let value: u32 = part.parse().ok()?;
        if value > 255 {
            return None;
        }
        out[i] = value as u8;
    }
    Some(out)
}

fn parse_ipv6_groups(text: &str) -> Option<Vec<u16>> {
    let parse_list = |part: &str, allow_ipv4: bool| -> Option<Vec<u16>> {
        if part.is_empty() {
            return Some(Vec::new());
        }
        let items: Vec<&str> = part.split(':').collect();
        let mut out = Vec::new();
        for (i, item) in items.iter().enumerate() {
            if i == items.len() - 1 && allow_ipv4 && item.contains('.') {
                let v4 = parse_strict_ipv4(item)?;
                out.push(((v4[0] as u16) << 8) | v4[1] as u16);
                out.push(((v4[2] as u16) << 8) | v4[3] as u16);
                continue;
            }
            if item.is_empty() || item.len() > 4 || !item.chars().all(|c| c.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u16::from_str_radix(item, 16).ok()?);
        }
        Some(out)
    };
    let halves: Vec<&str> = text.split("::").collect();
    if halves.len() > 2 {
        return None;
    }
    if halves.len() == 2 {
        let left = parse_list(halves[0], false)?;
        let right = parse_list(halves[1], true)?;
        if left.len() + right.len() > 8 {
            return None;
        }
        let zeros = 8 - left.len() - right.len();
        let mut out = left;
        out.extend(std::iter::repeat(0).take(zeros));
        out.extend(right);
        return Some(out);
    }
    let all = parse_list(text, true)?;
    if all.len() != 8 {
        return None;
    }
    Some(all)
}

fn parse_ipv6_bytes(text: &str) -> Option<[u8; 16]> {
    let groups = parse_ipv6_groups(text)?;
    let mut out = [0u8; 16];
    for (i, group) in groups.iter().enumerate() {
        out[i * 2] = (group >> 8) as u8;
        out[i * 2 + 1] = (group & 0xff) as u8;
    }
    Some(out)
}

fn is_private_ipv4(octets: [u8; 4]) -> bool {
    let [a, b, c, _] = octets;
    a == 0
        || a == 10
        || a == 127
        || (a == 100 && (64..=127).contains(&b))
        || (a == 169 && b == 254)
        || (a == 172 && (16..=31).contains(&b))
        || (a == 192 && b == 168)
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19))
        || a >= 224
}

fn is_private_ipv6(bytes: [u8; 16]) -> bool {
    let all_zero = |start: usize, end: usize| bytes[start..end].iter().all(|v| *v == 0);
    if all_zero(0, 16) {
        return true;
    }
    if all_zero(0, 15) && bytes[15] == 1 {
        return true;
    }
    if (bytes[0] & 0xfe) == 0xfc {
        return true;
    }
    if bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80 {
        return true;
    }
    if bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0xc0 {
        return true;
    }
    if bytes[0] == 0xff {
        return true;
    }
    let tail = [bytes[12], bytes[13], bytes[14], bytes[15]];
    if all_zero(0, 10) && bytes[10] == 0xff && bytes[11] == 0xff {
        return is_private_ipv4(tail);
    }
    if bytes[0] == 0x00
        && bytes[1] == 0x64
        && bytes[2] == 0xff
        && bytes[3] == 0x9b
        && all_zero(4, 12)
    {
        return is_private_ipv4(tail);
    }
    if all_zero(0, 12) && tail.iter().any(|v| *v != 0) {
        return is_private_ipv4(tail);
    }
    false
}

fn is_private_host(hostname: &str) -> bool {
    let mut host = hostname.trim().to_lowercase();
    if host.starts_with('[') && host.ends_with(']') {
        host = host[1..host.len() - 1].to_string();
    }
    if let Some(zone) = host.find('%') {
        host.truncate(zone);
    }
    while host.ends_with('.') {
        host.pop();
    }
    if host.is_empty() {
        return true;
    }
    let lower = host.to_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower == "metadata"
        || lower == "metadata.google.internal"
        || lower == "metadata.goog"
        || lower == "instance-data"
        || lower.ends_with(".internal")
        || lower.ends_with(".local")
    {
        return true;
    }
    if lower.contains(':') {
        return match parse_ipv6_bytes(&lower) {
            Some(bytes) => is_private_ipv6(bytes),
            None => true,
        };
    }
    if let Some(v4) = parse_loose_ipv4(&lower) {
        return is_private_ipv4(v4);
    }
    if lower.chars().all(|c| c.is_ascii_digit() || c == '.') {
        return true;
    }
    false
}

fn parse_http_url(raw: &str) -> Result<(String, String), &'static str> {
    let colon = match raw.find(':') {
        Some(index) => index,
        None => return Err("fetch rejected: invalid URL"),
    };
    let scheme_raw = &raw[..colon];
    if scheme_raw.is_empty() {
        return Err("fetch rejected: invalid URL");
    }
    let mut chars = scheme_raw.chars();
    let first = chars.next().unwrap_or('\0');
    if !first.is_ascii_alphabetic()
        || !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err("fetch rejected: invalid URL");
    }
    let scheme = scheme_raw.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("fetch rejected: only http and https URLs are allowed");
    }
    let rest = &raw[colon + 1..];
    let rest = rest
        .strip_prefix("//")
        .ok_or("fetch rejected: invalid URL")?;
    let authority_end = rest
        .find(|c| matches!(c, '/' | '?' | '#'))
        .unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty()
        || authority
            .chars()
            .any(|c| c == '\\' || c.is_whitespace() || c.is_control())
    {
        return Err("fetch rejected: invalid URL");
    }
    let hostport = match authority.rfind('@') {
        Some(index) => &authority[index + 1..],
        None => authority,
    };
    let host = if let Some(stripped) = hostport.strip_prefix('[') {
        let close = stripped.find(']').ok_or("fetch rejected: invalid URL")?;
        let host = &stripped[..close];
        let after = &stripped[close + 1..];
        if !after.is_empty() {
            let port = after
                .strip_prefix(':')
                .ok_or("fetch rejected: invalid URL")?;
            if port.is_empty()
                || !port.chars().all(|c| c.is_ascii_digit())
                || port.parse::<u16>().is_err()
            {
                return Err("fetch rejected: invalid URL");
            }
        }
        host
    } else {
        let host = if let Some(index) = hostport.rfind(':') {
            let host = &hostport[..index];
            let port = &hostport[index + 1..];
            if host.contains(':')
                || port.is_empty()
                || !port.chars().all(|c| c.is_ascii_digit())
                || port.parse::<u16>().is_err()
            {
                return Err("fetch rejected: invalid URL");
            }
            host
        } else {
            hostport
        };
        host
    };
    if host.is_empty()
        || host.contains('%')
        || !host.chars().all(|c| c.is_ascii_graphic())
        || host
            .chars()
            .any(|c| matches!(c, '[' | ']' | '@' | '/' | '?' | '#'))
    {
        return Err("fetch rejected: invalid URL");
    }
    Ok((scheme, host.to_ascii_lowercase()))
}

fn validate_fetch_url(raw: &str, allow_private: bool) -> Result<(), &'static str> {
    if raw.starts_with('-') {
        return Err("fetch rejected: URL must not start with '-'");
    }
    if raw.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}') {
        return Err("fetch rejected: invalid URL");
    }
    let (_scheme, host) = parse_http_url(raw)?;
    if !allow_private && is_private_host(&host) {
        return Err("fetch rejected: private or loopback host is not allowed");
    }
    Ok(())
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
    if let Err(message) = validate_fetch_url(&url, allow_private_fetch()) {
        return ToolResult::error(message);
    }
    let command = format!(
        "{} -sS -L --max-time 30 --proto =http,https --proto-redir =http,https -w '\\n{}%{{http_code}}' -- {}",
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
    fn rejects_unsafe_fetch_urls() {
        assert_eq!(
            validate_fetch_url("-o/tmp/x", false),
            Err("fetch rejected: URL must not start with '-'")
        );
        assert_eq!(
            validate_fetch_url("not a url", false),
            Err("fetch rejected: invalid URL")
        );
        for url in [
            "file:///etc/passwd",
            "ftp://example.com/a",
            "gopher://example.com/",
        ] {
            assert_eq!(
                validate_fetch_url(url, false),
                Err("fetch rejected: only http and https URLs are allowed"),
                "{url}"
            );
        }
        for url in [
            "http://localhost/",
            "http://foo.localhost/",
            "http://127.0.0.1/",
            "http://127.1/",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://0177.0.0.1/",
            "http://0x7f.1/",
            "http://0.0.0.0/",
            "http://10.0.0.1/",
            "http://172.16.0.1/",
            "http://192.168.1.1/",
            "http://169.254.169.254/latest/meta-data/",
            "http://100.64.0.1/",
            "http://[::1]/",
            "http://[::]/",
            "http://[fc00::1]/",
            "http://[fd12:3456::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:192.168.0.1]/",
            "http://metadata.google.internal/",
            "http://printer.local/",
            "http://api.internal/",
        ] {
            assert_eq!(
                validate_fetch_url(url, false),
                Err("fetch rejected: private or loopback host is not allowed"),
                "{url}"
            );
        }
    }

    #[test]
    fn allows_public_and_explicitly_private_fetch_urls() {
        for url in [
            "https://example.com/a?b=c",
            "http://8.8.8.8/",
            "http://172.32.0.1/",
            "http://172.15.0.1/",
            "http://[2606:4700:4700::1111]/",
            "http://[::ffff:8.8.8.8]/",
        ] {
            assert_eq!(validate_fetch_url(url, false), Ok(()), "{url}");
        }
        assert_eq!(validate_fetch_url("http://127.0.0.1:8888/", true), Ok(()));
        assert_eq!(validate_fetch_url("http://localhost/", true), Ok(()));
        assert!(!is_private_host("example.com"));
        assert!(is_private_host("127.0.0.1"));
        assert!(is_private_host("[::1]"));
    }

    #[test]
    fn fetch_returns_validation_errors_without_running_curl() {
        let result = fetch(&json!({ "url": "http://127.0.0.1/" }), Path::new("."));
        assert_eq!(result.is_error, Some(true));
        let result = fetch(&json!({ "url": "file:///etc/passwd" }), Path::new("."));
        assert_eq!(result.is_error, Some(true));
    }

    #[test]
    fn encodes_like_encode_uri_component() {
        assert_eq!(encode_uri_component("a b/中"), "a%20b%2F%E4%B8%AD");
        assert_eq!(encode_uri_component("a!~*'()"), "a!~*'()");
    }
}
