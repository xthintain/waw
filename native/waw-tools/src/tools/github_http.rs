//! Shared GitHub HTTP/auth transport for `github::inspect` and `github::search`.
//! Keeps the curl invocation and rate-limit parsing out of the search engine.

use serde_json::Value;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use super::web::encode_uri_component;
use crate::shell::{self, Flavor};

const STATUS_MARK: &str = "__HTTP_STATUS__:";
const MAX_OUTPUT: usize = 8 << 20;

static HEADER_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
pub(crate) struct RateLimit {
    pub limit: u64,
    pub remaining: u64,
    pub reset_at: String,
}

fn quote_for_platform(value: &str) -> String {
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

pub(crate) fn api_base() -> String {
    let raw = env::var("GITHUB_API_BASE").unwrap_or_default();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "https://api.github.com".to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
}

fn host_config_dir(args: &Value) -> Option<PathBuf> {
    let raw = args.get("__configDir")?.as_str()?.trim();
    (!raw.is_empty()).then(|| PathBuf::from(raw))
}

pub(crate) fn resolve_token(args: &Value) -> String {
    let env_token = env::var("GITHUB_TOKEN").unwrap_or_default();
    if !env_token.trim().is_empty() {
        return env_token.trim().to_string();
    }
    let Some(dir) = host_config_dir(args) else {
        return String::new();
    };
    let Ok(raw) = fs::read_to_string(dir.join("github.json")) else {
        return String::new();
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return String::new();
    };
    parsed
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn status_and_body(raw: &str) -> (u16, &str) {
    match raw.rfind(STATUS_MARK) {
        Some(at) => (
            raw[at + STATUS_MARK.len()..].trim().parse().unwrap_or(0),
            raw[..at].strip_suffix('\n').unwrap_or(&raw[..at]),
        ),
        None => (0, raw),
    }
}

fn parse_rate_limit(headers: &str) -> Option<RateLimit> {
    let mut limit: Option<u64> = Some(0);
    let mut remaining: Option<u64> = Some(0);
    let mut reset: Option<u64> = Some(0);
    for line in headers.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim().to_ascii_lowercase();
        let value = value.trim();
        match key.as_str() {
            "x-ratelimit-limit" => limit = value.parse().ok(),
            "x-ratelimit-remaining" => remaining = value.parse().ok(),
            "x-ratelimit-reset" => reset = value.parse().ok(),
            _ => {}
        }
    }
    let limit = limit?;
    let remaining = remaining?;
    let reset_at = reset
        .filter(|value| *value > 0)
        .and_then(|seconds| {
            chrono::DateTime::<chrono::Utc>::from_timestamp(seconds as i64, 0)
                .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        })
        .unwrap_or_default();
    Some(RateLimit {
        limit,
        remaining,
        reset_at,
    })
}

fn header_file() -> PathBuf {
    let id = HEADER_COUNTER.fetch_add(1, Ordering::Relaxed);
    env::temp_dir().join(format!("waw-tools-gh-{}-{id}.headers", std::process::id()))
}

fn curl_get(url: &str, headers: &[String], timeout_secs: u64) -> (u16, String, String) {
    let header_path = header_file();
    let header_arg = quote_for_platform(&header_path.to_string_lossy());
    let mut command = format!(
        "{} -sS -L --max-time {} -D {} -w '\\n{}%{{http_code}}'",
        curl_binary(),
        timeout_secs,
        header_arg,
        STATUS_MARK
    );
    for header in headers {
        command.push_str(&format!(" -H {}", quote_for_platform(header)));
    }
    command.push(' ');
    command.push_str(&quote_for_platform(url));
    let run = shell::run(
        &command,
        ".",
        None,
        Duration::from_secs(timeout_secs + 1),
        MAX_OUTPUT,
    );
    let header_text = fs::read_to_string(&header_path).unwrap_or_default();
    let _ = fs::remove_file(&header_path);
    if run.timed_out || run.exit_code != Some(0) {
        return (0, String::new(), header_text);
    }
    let (status, body) = status_and_body(&run.stdout);
    (status, body.to_string(), header_text)
}

fn github_headers(token: &str) -> Vec<String> {
    let mut headers = vec![
        "accept: application/vnd.github+json".to_string(),
        "user-agent: waw-github-discover/1".to_string(),
        "x-github-api-version: 2022-11-28".to_string(),
    ];
    if !token.trim().is_empty() {
        headers.push(format!("authorization: Bearer {}", token.trim()));
    }
    headers
}

pub(crate) fn fetch_json(
    url: &str,
    token: &str,
    timeout_secs: u64,
) -> (u16, Option<Value>, Option<RateLimit>) {
    let (status, body, headers) = curl_get(url, &github_headers(token), timeout_secs);
    if status == 0 {
        return (0, None, None);
    }
    let rate = parse_rate_limit(&headers);
    if !(200..300).contains(&status) {
        return (status, None, rate);
    }
    (status, serde_json::from_str(&body).ok(), rate)
}

pub(crate) fn repo_url(owner: &str, repo: &str) -> String {
    format!(
        "{}/repos/{}/{}",
        api_base(),
        encode_uri_component(owner),
        encode_uri_component(repo)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_github_rate_headers() {
        let rate = parse_rate_limit(
            "HTTP/1.1 200 OK\r\nX-RateLimit-Limit: 30\r\nX-RateLimit-Remaining: 29\r\nX-RateLimit-Reset: 1700000000\r\n\r\n",
        )
        .expect("rate");
        assert_eq!(rate.limit, 30);
        assert_eq!(rate.remaining, 29);
        assert!(rate.reset_at.ends_with('Z'));
    }
}
