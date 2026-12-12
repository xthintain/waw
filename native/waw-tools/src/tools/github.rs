//! `github::inspect`.
//!
//! The GitHub discovery plugin's search planner stays in TS; this handler is
//! the repo-inspection half: metadata, recursive tree, README excerpt, MCP
//! hints and install suggestions. HTTP goes through the same curl path the
//! `web::*` tools use, so the sidecar needs no TLS stack.

use base64::Engine;
use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::result::{arg_string, ToolResult};
use super::web::encode_uri_component;
use crate::shell::{self, Flavor};

const STATUS_MARK: &str = "__HTTP_STATUS__:";
const README_MAX_CHARS: usize = 3_200;
const RAW_FILE_MAX_CHARS: usize = 12_000;
const MAX_OUTPUT: usize = 4 << 20;
const USER_AGENT: &str = "waw-github-discover/1";

const SKILL_TOPICS: &[&str] = &[
    "agent-skills",
    "agent-skill",
    "claude-skills",
    "claude-skill",
    "claude-code-skills",
    "codex-skills",
    "ai-skills",
    "skill-md",
    "skills",
];
const MCP_TOPICS: &[&str] = &[
    "mcp",
    "mcp-server",
    "mcp-servers",
    "model-context-protocol",
    "modelcontextprotocol",
    "fastmcp",
    "mcp-client",
    "mcp-tools",
];
const PLUGIN_TOPICS: &[&str] = &[
    "claude-code-plugin",
    "claude-plugin",
    "waw-plugin",
    "agent-plugin",
    "opencode-plugin",
    "cursor-plugin",
    "vscode-extension",
    "plugin",
    "plugins",
];
const RESERVED_ROOTS: &[&str] = &[
    "search",
    "topics",
    "explore",
    "trending",
    "settings",
    "notifications",
    "marketplace",
    "sponsors",
    "orgs",
];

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

fn api_base() -> String {
    let raw = env::var("GITHUB_API_BASE").unwrap_or_default();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "https://api.github.com".to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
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

fn host_config_dir(args: &Value) -> Option<PathBuf> {
    let raw = args.get("__configDir")?.as_str()?.trim();
    (!raw.is_empty()).then(|| PathBuf::from(raw))
}

fn resolve_token(args: &Value) -> String {
    let env_token = env::var("GITHUB_TOKEN").unwrap_or_default();
    if !env_token.trim().is_empty() {
        return env_token.trim().to_string();
    }
    let Some(dir) = host_config_dir(args) else {
        return String::new();
    };
    let raw = match fs::read_to_string(dir.join("github.json")) {
        Ok(raw) => raw,
        Err(_) => return String::new(),
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    parsed
        .get("token")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn auth_header(token: &str) -> Vec<String> {
    if token.trim().is_empty() {
        Vec::new()
    } else {
        vec![format!("authorization: Bearer {}", token.trim())]
    }
}

/// GET a URL through curl and return `(status, body)`. A transport failure is
/// status 0, matching the TS `fetch` catch branch.
fn curl_get(url: &str, headers: &[String], timeout_secs: u64) -> (u16, String) {
    let mut command = format!(
        "{} -sS -L --max-time {} -w '\\n{}%{{http_code}}'",
        curl_binary(),
        timeout_secs,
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
    if run.timed_out || run.exit_code != Some(0) {
        return (0, String::new());
    }
    let (status, body) = status_and_body(&run.stdout);
    (status, body.to_string())
}

fn curl_json(url: &str, token: &str, timeout_secs: u64) -> (u16, Option<Value>) {
    let mut headers = vec![
        "accept: application/vnd.github+json".to_string(),
        format!("user-agent: {USER_AGENT}"),
        "x-github-api-version: 2022-11-28".to_string(),
    ];
    headers.extend(auth_header(token));
    let (status, body) = curl_get(url, &headers, timeout_secs);
    if !(200..300).contains(&status) {
        return (status, None);
    }
    (status, serde_json::from_str(&body).ok())
}

fn clean(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string()
}

fn number(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn slice_utf16(value: &str, max: usize) -> String {
    if utf16_len(value) <= max {
        return value.to_string();
    }
    let mut units = 0;
    let mut end = 0;
    for (idx, ch) in value.char_indices() {
        let width = ch.len_utf16();
        if units + width > max {
            end = idx;
            break;
        }
        units += width;
        end = idx + ch.len_utf8();
    }
    value[..end].to_string()
}

struct DirectRepo {
    owner: String,
    repo: String,
    full_name: String,
}

fn split_direct(input: &str) -> Option<DirectRepo> {
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let path = if let Some(rest) = trimmed
        .strip_prefix("https://github.com/")
        .or_else(|| trimmed.strip_prefix("http://github.com/"))
        .or_else(|| trimmed.strip_prefix("https://www.github.com/"))
        .or_else(|| trimmed.strip_prefix("http://www.github.com/"))
    {
        rest
    } else if trimmed.contains("://") {
        return None;
    } else {
        trimmed
    };
    let mut parts = path.split('/');
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim().trim_end_matches(".git");
    if owner.is_empty() || repo.is_empty() {
        return None;
    }
    if !owner
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '.' || ch == '-')
        || !repo
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '.' || ch == '-')
    {
        return None;
    }
    if RESERVED_ROOTS.contains(&owner.to_ascii_lowercase().as_str()) {
        return None;
    }
    Some(DirectRepo {
        owner: owner.to_string(),
        repo: repo.to_string(),
        full_name: format!("{owner}/{repo}"),
    })
}

fn repo_path(owner: &str, repo: &str) -> String {
    format!(
        "/repos/{}/{}",
        encode_uri_component(owner),
        encode_uri_component(repo)
    )
}

fn fetch_json(url: &str, token: &str) -> (u16, Option<Value>) {
    curl_json(url, token, 8)
}

fn fetch_contents(
    owner: &str,
    repo: &str,
    branch: &str,
    file_path: &str,
    token: &str,
) -> Option<String> {
    let encoded = file_path
        .split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/");
    let url = format!(
        "{}{}/contents/{}?ref={}",
        api_base(),
        repo_path(owner, repo),
        encoded,
        encode_uri_component(branch)
    );
    let (status, data) = fetch_json(&url, token);
    if (200..300).contains(&status) {
        if let Some(data) = data {
            if data.get("encoding").and_then(Value::as_str) == Some("base64") {
                if let Some(content) = data.get("content").and_then(Value::as_str) {
                    let compact: String =
                        content.chars().filter(|ch| !ch.is_whitespace()).collect();
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(compact) {
                        let text = String::from_utf8_lossy(&bytes).to_string();
                        return Some(slice_utf16(&text, RAW_FILE_MAX_CHARS));
                    }
                }
            }
        }
    }
    None
}

fn fetch_raw(
    owner: &str,
    repo: &str,
    branch: &str,
    file_path: &str,
    token: &str,
) -> Option<String> {
    // Prefer the contents API when a token is set (private repos, no raw cache
    // lag); fall back to raw.githubusercontent.com for anonymous mode.
    if !token.trim().is_empty() {
        if let Some(text) = fetch_contents(owner, repo, branch, file_path, token) {
            return Some(text);
        }
    }
    let encoded = file_path
        .split('/')
        .map(encode_uri_component)
        .collect::<Vec<_>>()
        .join("/");
    let url = format!(
        "https://raw.githubusercontent.com/{}/{}/{}/{}",
        encode_uri_component(owner),
        encode_uri_component(repo),
        encode_uri_component(branch),
        encoded
    );
    let (status, body) = curl_get(&url, &[format!("user-agent: {USER_AGENT}")], 6);
    (200..300)
        .contains(&status)
        .then(|| slice_utf16(&body, RAW_FILE_MAX_CHARS))
}

fn clean_readme_excerpt(raw: &str) -> (String, bool) {
    let badge = Regex::new(r"(?m)^\s*\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)\s*$").expect("badge regex");
    let html_img =
        Regex::new(r"(?i)<p[^>]*>\s*(?:<a[^>]*>)?<img[^>]*>(?:</a>)?\s*</p>").expect("img regex");
    let html_tag = Regex::new(r"(?i)</?(?:div|p|center|picture|source)[^>]*>").expect("tag regex");
    let blank = Regex::new(r"\n{3,}").expect("blank regex");
    let mut cleaned = badge.replace_all(raw, "").to_string();
    cleaned = html_img.replace_all(&cleaned, "").to_string();
    cleaned = html_tag.replace_all(&cleaned, "").to_string();
    cleaned = blank.replace_all(&cleaned, "\n\n").to_string();
    let cleaned = cleaned.trim().to_string();
    if utf16_len(&cleaned) <= README_MAX_CHARS {
        return (cleaned, false);
    }
    (
        format!("{}\n…（已截断）", slice_utf16(&cleaned, README_MAX_CHARS)),
        true,
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpConfig {
    file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    package_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transport: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    raw_snippet: Option<String>,
}

fn extract_mcp_hints(readme: &str) -> Vec<McpConfig> {
    let npx =
        Regex::new(r"npx\s+(?:-y\s+)?([@a-zA-Z0-9._/-]+(?:@[a-zA-Z0-9._-]+)?)").expect("npx regex");
    let uvx = Regex::new(r"uvx\s+([a-zA-Z0-9._-]+(?:\[[^\]]+\])?)").expect("uvx regex");
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for capture in npx.captures_iter(readme) {
        let Some(matched) = capture.get(0) else {
            continue;
        };
        let pkg = capture.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        if pkg.is_empty()
            || pkg.starts_with('-')
            || pkg.len() < 3
            || !seen.insert(format!("npx:{pkg}"))
        {
            continue;
        }
        found.push(McpConfig {
            file: "README.md".into(),
            package_name: Some(pkg.to_string()),
            command: Some("npx".into()),
            args: Some(vec!["-y".into(), pkg.to_string()]),
            transport: Some("stdio".into()),
            url: None,
            raw_snippet: Some(matched.as_str().to_string()),
        });
        if found.len() >= 3 {
            break;
        }
    }

    for capture in uvx.captures_iter(readme) {
        let Some(matched) = capture.get(0) else {
            continue;
        };
        let pkg = capture.get(1).map(|m| m.as_str().trim()).unwrap_or("");
        if pkg.is_empty() || pkg.starts_with('-') || !seen.insert(format!("uvx:{pkg}")) {
            continue;
        }
        found.push(McpConfig {
            file: "README.md".into(),
            package_name: Some(pkg.to_string()),
            command: Some("uvx".into()),
            args: Some(vec![pkg.to_string()]),
            transport: Some("stdio".into()),
            url: None,
            raw_snippet: Some(matched.as_str().to_string()),
        });
        if found.len() >= 4 {
            break;
        }
    }
    found
}

fn parse_package_json_mcp(raw: &str, file: &str) -> Option<McpConfig> {
    let parsed: Value = serde_json::from_str(raw).ok()?;
    let name = parsed
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let has_bin = parsed.get("bin").map(|bin| !bin.is_null()).unwrap_or(false);
    let dep = |key: &str| {
        parsed
            .get(key)
            .and_then(Value::as_object)
            .map(|deps| {
                deps.contains_key("@modelcontextprotocol/sdk") || deps.contains_key("fastmcp")
            })
            .unwrap_or(false)
    };
    let has_mcp_dep = dep("dependencies") || dep("devDependencies");
    if name.is_empty() || (!has_bin && !has_mcp_dep) {
        return None;
    }
    Some(McpConfig {
        file: file.to_string(),
        package_name: Some(name.clone()),
        command: Some("npx".into()),
        args: Some(vec!["-y".into(), name]),
        transport: Some("stdio".into()),
        url: None,
        raw_snippet: None,
    })
}

fn safe_server_id(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    let without_scope = lower
        .strip_prefix('@')
        .and_then(|rest| rest.split_once('/').map(|(_, tail)| tail))
        .unwrap_or(&lower);
    let cleaned: String = without_scope
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '.' || ch == '_' || ch == '-' {
                ch
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    let result = slice_utf16(trimmed, 48);
    if result.is_empty() {
        "mcp-server".to_string()
    } else {
        result
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallSuggestion {
    kind: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    r#ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subdir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    args: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InspectResult {
    full_name: String,
    url: String,
    description: String,
    stars: u64,
    forks: u64,
    language: String,
    license: String,
    default_branch: String,
    updated_at: String,
    topics: Vec<String>,
    kind: String,
    readme_excerpt: String,
    readme_truncated: bool,
    skill_paths: Vec<String>,
    plugin_files: Vec<String>,
    mcp_configs: Vec<McpConfig>,
    install_suggestions: Vec<InstallSuggestion>,
    root_files: Vec<String>,
}

fn name_tokens(repo: &str) -> Vec<String> {
    fn split_camel(part: &str) -> Vec<String> {
        let chars = part.chars().collect::<Vec<_>>();
        let mut out = Vec::new();
        let mut start = 0;
        for i in 1..chars.len() {
            let prev = chars[i - 1];
            let current = chars[i];
            let next = chars.get(i + 1).copied();
            let boundary = (prev.is_ascii_lowercase() && current.is_ascii_uppercase())
                || (prev.is_ascii_uppercase()
                    && current.is_ascii_uppercase()
                    && next.map(|next| next.is_ascii_lowercase()).unwrap_or(false))
                || (prev.is_ascii_alphabetic() && current.is_ascii_digit())
                || (prev.is_ascii_digit() && current.is_ascii_alphabetic());
            if boundary {
                out.push(part[start..i].to_ascii_lowercase());
                start = i;
            }
        }
        out.push(part[start..].to_ascii_lowercase());
        out.retain(|token| !token.is_empty());
        out
    }

    let mut out = Vec::new();
    for part in repo.split(|ch: char| !ch.is_ascii_alphanumeric()) {
        if part.is_empty() {
            continue;
        }
        let lower = part.to_ascii_lowercase();
        let mut pieces = split_camel(part);
        // `playwrightmcp` is tokenized as `playwright` + `mcp` by the TS
        // planner; the classifier relies on that to recognize a glued suffix.
        for suffix in [
            "mcp", "skills", "skill", "plugins", "plugin", "server", "cli",
        ] {
            if lower.len() >= suffix.len() + 3 && lower.ends_with(suffix) {
                let stem = &lower[..lower.len() - suffix.len()];
                pieces = vec![stem.to_string(), suffix.to_string()];
                break;
            }
        }
        out.extend(pieces);
    }
    out
}

fn has_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '.')
        .any(|part| part.eq_ignore_ascii_case(word))
}

fn classify_kind(
    full_name: &str,
    repo: &str,
    description: &str,
    topics: &[String],
    skill_paths: &[String],
    plugin_files: &[String],
) -> String {
    let name_lower = repo.to_ascii_lowercase();
    let tokens = name_tokens(repo);
    let full_lower = full_name.to_ascii_lowercase();
    let desc_lower = description.to_ascii_lowercase();
    let topics_lower = topics
        .iter()
        .map(|topic| topic.to_ascii_lowercase())
        .collect::<Vec<_>>();
    let topics_flat = topics_lower.join(" ");

    let mut skill = 0.0_f64;
    if !skill_paths.is_empty() {
        skill += 0.9;
    } else if has_word(&desc_lower, "skill.md") {
        skill += 0.65;
    }
    if topics_lower
        .iter()
        .any(|topic| SKILL_TOPICS.contains(&topic.as_str()))
    {
        skill += 0.65;
    }
    let skill_name = tokens
        .iter()
        .any(|token| token == "skill" || token == "skills")
        || name_lower
            .split(['-', '_'])
            .any(|part| part == "skill" || part == "skills");
    if skill_name {
        let ai = [
            "claude",
            "agent",
            "codex",
            "cursor",
            "copilot",
            "llm",
            "ai",
            "anthropic",
            "openclaw",
            "clawhub",
            "waw",
            "prompt",
        ]
        .iter()
        .any(|word| {
            full_lower.contains(word) || desc_lower.contains(word) || topics_flat.contains(word)
        });
        skill += if ai { 0.58 } else { 0.15 };
    }
    if [
        "agent skills",
        "claude skills",
        "claude code skills",
        "codex skills",
    ]
    .iter()
    .any(|phrase| desc_lower.contains(phrase))
    {
        skill += 0.55;
    }

    let mut mcp = 0.0_f64;
    if topics_lower
        .iter()
        .any(|topic| MCP_TOPICS.contains(&topic.as_str()))
    {
        mcp += 0.72;
    }
    if name_lower.contains("mcp") {
        let exact = tokens.iter().any(|token| token == "mcp")
            || name_lower.split(['-', '_']).any(|part| part == "mcp")
            || name_lower.contains("mcpserver")
            || name_lower.contains("fastmcp");
        mcp += if exact { 0.75 } else { 0.45 };
    }
    if [
        "model context protocol",
        "mcp server",
        "mcp-server",
        "fastmcp",
    ]
    .iter()
    .any(|phrase| desc_lower.contains(phrase))
    {
        mcp += 0.68;
    } else if has_word(&desc_lower, "mcp") {
        mcp += 0.35;
    }

    let mut plugin = 0.0_f64;
    if !plugin_files.is_empty() {
        plugin += 0.85;
    }
    if topics_lower
        .iter()
        .any(|topic| PLUGIN_TOPICS.contains(&topic.as_str()))
    {
        plugin += 0.68;
    }
    let plugin_name = tokens
        .iter()
        .any(|token| token == "plugin" || token == "plugins")
        || name_lower
            .split(['-', '_'])
            .any(|part| part == "plugin" || part == "plugins")
        || name_lower.contains("extension");
    if plugin_name {
        let ai = [
            "claude", "agent", "waw", "cursor", "codex", "opencode", "vscode", "mcp", "ai", "llm",
        ]
        .iter()
        .any(|word| {
            full_lower.contains(word) || desc_lower.contains(word) || topics_flat.contains(word)
        });
        plugin += if ai { 0.6 } else { 0.32 };
    }
    if [
        "claude plugin",
        "claude code plugin",
        "waw plugin",
        "agent plugin",
        "plugin for",
    ]
    .iter()
    .any(|phrase| desc_lower.contains(phrase))
    {
        plugin += 0.55;
    }

    let skill = skill.clamp(0.0, 1.5);
    let mcp = mcp.clamp(0.0, 1.5);
    let plugin = plugin.clamp(0.0, 1.5);
    let mut scored = [("skill", skill), ("mcp", mcp), ("plugin", plugin)];
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    if scored[0].1 >= 0.5 {
        scored[0].0.to_string()
    } else {
        "project".to_string()
    }
}

fn inspect_repo(args: &Value) -> Result<InspectResult, String> {
    let raw_repo = arg_string(args, "repo").trim().to_string();
    if raw_repo.is_empty() {
        return Err("repo is required".into());
    }
    let direct = split_direct(&raw_repo)
        .ok_or_else(|| format!("无效的仓库标识：{raw_repo}（应为 owner/repo 或 GitHub URL）"))?;
    let token = resolve_token(args);
    let base = api_base();

    let meta_url = format!("{}{}", base, repo_path(&direct.owner, &direct.repo));
    let (meta_status, meta_data) = fetch_json(&meta_url, &token);
    let Some(meta) = meta_data else {
        return Err(if meta_status == 404 {
            format!("仓库不存在或无权限访问：{}", direct.full_name)
        } else {
            format!("读取仓库元数据失败（HTTP {meta_status}）")
        });
    };

    let branch = meta
        .get("default_branch")
        .and_then(Value::as_str)
        .unwrap_or("main")
        .trim()
        .to_string();
    let branch = if branch.is_empty() {
        "main".to_string()
    } else {
        branch
    };
    let tree_url = format!(
        "{}{}/git/trees/{}?recursive=1",
        base,
        repo_path(&direct.owner, &direct.repo),
        encode_uri_component(&branch)
    );
    let (_, tree_data) = fetch_json(&tree_url, &token);
    let blobs = tree_data
        .as_ref()
        .and_then(|value| value.get("tree"))
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter(|entry| entry.get("type").and_then(Value::as_str) == Some("blob"))
                .filter_map(|entry| entry.get("path").and_then(Value::as_str))
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    let include_readme = args
        .get("includeReadme")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let readme = if include_readme {
        fetch_raw(&direct.owner, &direct.repo, &branch, "README.md", &token)
            .or_else(|| fetch_raw(&direct.owner, &direct.repo, &branch, "readme.md", &token))
    } else {
        None
    };
    let package = fetch_raw(&direct.owner, &direct.repo, &branch, "package.json", &token);

    let root_files = blobs
        .iter()
        .filter(|path| !path.contains('/'))
        .take(24)
        .cloned()
        .collect::<Vec<_>>();
    let skill_paths = blobs
        .iter()
        .filter(|path| {
            path.to_ascii_lowercase().ends_with("/skill.md")
                || path.eq_ignore_ascii_case("SKILL.md")
        })
        .take(30)
        .cloned()
        .collect::<Vec<_>>();
    let plugin_files = blobs
        .iter()
        .filter(|path| {
            let lower = path.to_ascii_lowercase();
            lower.ends_with(".plugin.mjs")
                || lower.ends_with("/plugin.json")
                || lower == "plugin.json"
        })
        .take(12)
        .cloned()
        .collect::<Vec<_>>();

    let mut mcp_configs = Vec::new();
    if let Some(package) = package.as_deref() {
        if let Some(config) = parse_package_json_mcp(package, "package.json") {
            mcp_configs.push(config);
        }
    }
    if let Some(readme) = readme.as_deref() {
        for hint in extract_mcp_hints(readme) {
            if !mcp_configs.iter().any(|current| {
                current.command == hint.command && current.package_name == hint.package_name
            }) {
                mcp_configs.push(hint);
            }
        }
    }

    let full_name = meta
        .get("full_name")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| direct.full_name.clone());
    let repo = meta
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&direct.repo)
        .to_string();
    let url = meta
        .get("html_url")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| format!("https://github.com/{full_name}"));
    let description = clean(meta.get("description"));
    let topics: Vec<String> = meta
        .get("topics")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let stars = number(meta.get("stargazers_count"));
    let forks = number(meta.get("forks_count"));
    let language = clean(meta.get("language"));
    let license = meta
        .get("license")
        .and_then(|value| value.get("spdx_id"))
        .and_then(Value::as_str)
        .filter(|value| *value != "NOASSERTION")
        .unwrap_or("")
        .to_string();
    let updated_at = meta
        .get("pushed_at")
        .and_then(Value::as_str)
        .or_else(|| meta.get("updated_at").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();

    let kind = classify_kind(
        &full_name,
        &repo,
        &description,
        &topics,
        &skill_paths,
        &plugin_files,
    );
    let (readme_excerpt, readme_truncated) = match readme.as_deref() {
        Some(raw) => clean_readme_excerpt(raw),
        None => (String::new(), false),
    };

    let mut install_suggestions = Vec::new();
    if !skill_paths.is_empty() {
        let requested = args
            .get("subdir")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .trim_matches('/')
            .to_string();
        let picked = if requested.is_empty() {
            skill_paths[0].clone()
        } else {
            skill_paths
                .iter()
                .find(|path| path.starts_with(&format!("{requested}/")))
                .cloned()
                .unwrap_or_else(|| skill_paths[0].clone())
        };
        let subdir = picked
            .trim_end_matches("/SKILL.md")
            .trim_end_matches("/skill.md")
            .trim_end_matches("SKILL.md")
            .trim_end_matches("skill.md")
            .trim_matches('/')
            .to_string();
        install_suggestions.push(InstallSuggestion {
            kind: "skill".into(),
            label: if subdir.is_empty() {
                "安装技能书".into()
            } else {
                format!("安装技能书 ({subdir})")
            },
            r#ref: Some(full_name.clone()),
            subdir: (!subdir.is_empty()).then_some(subdir),
            id: None,
            command: None,
            args: None,
            url: None,
        });
    }

    for mcp in mcp_configs.iter().take(2) {
        if let (Some(command), Some(mcp_args)) = (&mcp.command, &mcp.args) {
            install_suggestions.push(InstallSuggestion {
                kind: "mcp-stdio".into(),
                label: format!("添加 MCP ({command} {})", mcp_args.join(" ")),
                r#ref: None,
                subdir: None,
                id: Some(safe_server_id(
                    &mcp.package_name.clone().unwrap_or_else(|| repo.clone()),
                )),
                command: Some(command.clone()),
                args: Some(mcp_args.clone()),
                url: None,
            });
        }
    }

    if let Some(first) = plugin_files.first() {
        install_suggestions.push(InstallSuggestion {
            kind: "plugin".into(),
            label: format!("代码插件 ({first})"),
            r#ref: Some(full_name.clone()),
            subdir: None,
            id: None,
            command: None,
            args: None,
            url: None,
        });
    }

    if install_suggestions.is_empty() {
        install_suggestions.push(InstallSuggestion {
            kind: "clone".into(),
            label: format!("克隆仓库 {full_name}"),
            r#ref: Some(full_name.clone()),
            subdir: None,
            id: None,
            command: None,
            args: None,
            url: Some(url.clone()),
        });
    }

    Ok(InspectResult {
        full_name,
        url,
        description,
        stars,
        forks,
        language,
        license,
        default_branch: branch,
        updated_at,
        topics,
        kind,
        readme_excerpt,
        readme_truncated,
        skill_paths,
        plugin_files,
        mcp_configs,
        install_suggestions,
        root_files,
    })
}

pub fn inspect(args: &Value, _workspace_root: &Path) -> ToolResult {
    match inspect_repo(args) {
        Ok(result) => ToolResult::json(&serde_json::to_value(result).unwrap_or_else(|_| json!({}))),
        Err(message) => ToolResult::error(message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_direct_repo_and_urls() {
        let direct = split_direct("owner/repo.git").expect("direct");
        assert_eq!(direct.full_name, "owner/repo");
        let url = split_direct("https://github.com/owner/repo/tree/main").expect("url");
        assert_eq!(url.full_name, "owner/repo");
        assert!(split_direct("https://gitlab.com/owner/repo").is_none());
        assert!(split_direct("search/thing").is_none());
    }

    #[test]
    fn extracts_mcp_hints_in_the_same_order() {
        let hints = extract_mcp_hints(
            "Run `npx -y @scope/server` or `uvx tool`. Also npx -y @scope/server",
        );
        assert_eq!(hints.len(), 2);
        assert_eq!(hints[0].command.as_deref(), Some("npx"));
        assert_eq!(hints[0].package_name.as_deref(), Some("@scope/server"));
        assert_eq!(hints[1].command.as_deref(), Some("uvx"));
    }

    #[test]
    fn classifies_skill_and_plugin_repositories() {
        let skill = classify_kind(
            "owner/skills",
            "skills",
            "Agent skills for Claude",
            &[],
            &["pdf/SKILL.md".to_string()],
            &[],
        );
        assert_eq!(skill, "skill");
        let plugin = classify_kind(
            "owner/waw-plugin",
            "waw-plugin",
            "A WAW plugin",
            &[],
            &[],
            &["plugin.json".to_string()],
        );
        assert_eq!(plugin, "plugin");
        let camel = classify_kind("owner/mcpServer", "mcpServer", "A server", &[], &[], &[]);
        assert_eq!(camel, "mcp");
        let glued = classify_kind(
            "owner/playwrightmcp",
            "playwrightmcp",
            "Browser automation",
            &[],
            &[],
            &[],
        );
        assert_eq!(glued, "mcp");
    }
}
