//! `github::search`: the multi-lane search client and cache. Planner, ranker,
//! HTTP transport and the model-facing projection live in sibling modules.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::github_http::{api_base, fetch_json, repo_url, resolve_token, RateLimit};
use super::github_plan::{plan_search, Lane};
use super::github_projection::{search_json, search_limit};
use super::github_rank::{rank_candidates, LaneHit, RawCandidate};
use super::result::{arg_string, js_number, ToolResult};
use super::web::encode_uri_component;

const CACHE_TTL_MS: u128 = 5 * 60_000;
const CACHE_MAX: usize = 80;

#[derive(Clone, Debug)]
#[allow(dead_code)] // `label` is carried for parity with the TS lane summary.
pub(crate) struct LaneSummary {
    pub(crate) id: String,
    pub(crate) api: String,
    pub(crate) q: String,
    pub(crate) label: String,
    pub(crate) count: usize,
    pub(crate) error: Option<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct SearchResult {
    pub(crate) query: String,
    pub(crate) kind: String,
    pub(crate) auth_mode: String,
    pub(crate) elapsed_ms: u64,
    pub(crate) cached: bool,
    pub(crate) corrections: Vec<(String, String)>,
    pub(crate) translations: Vec<(String, Vec<String>)>,
    pub(crate) lanes_run: Vec<LaneSummary>,
    pub(crate) rate_limited: bool,
    pub(crate) rate_limit: Option<RateLimit>,
    pub(crate) warnings: Vec<String>,
    pub(crate) hits: Vec<super::github_rank::Hit>,
}

#[derive(Clone)]
struct CacheEntry {
    key: String,
    expires: Instant,
    result: SearchResult,
}

fn cache() -> &'static Mutex<Vec<CacheEntry>> {
    static CACHE: OnceLock<Mutex<Vec<CacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn ensure_candidate(map: &mut HashMap<String, RawCandidate>, repo: &Value) -> Option<()> {
    let full_name = repo.get("full_name").and_then(Value::as_str)?.trim();
    if !full_name.contains('/') {
        return None;
    }
    let key = full_name.to_lowercase();
    if let Some(existing) = map.get_mut(&key) {
        if let Some(stars) = repo.get("stargazers_count").and_then(Value::as_u64) {
            if stars > existing.stars {
                existing.stars = stars;
            }
        }
        if let Some(forks) = repo.get("forks_count").and_then(Value::as_u64) {
            if forks > existing.forks {
                existing.forks = forks;
            }
        }
        if let Some(topics) = repo.get("topics").and_then(Value::as_array) {
            if topics.len() > existing.topics.len() {
                existing.topics = topics
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect();
            }
        }
        if existing.description.is_empty() {
            existing.description = repo
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
        }
        if existing.language.is_empty() {
            existing.language = repo
                .get("language")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
        }
        if existing.license.is_empty() {
            let license = repo
                .get("license")
                .and_then(|value| value.get("spdx_id"))
                .and_then(Value::as_str)
                .unwrap_or("");
            if license != "NOASSERTION" {
                existing.license = license.to_string();
            }
        }
        if existing.updated_at.is_empty() {
            existing.updated_at = repo
                .get("pushed_at")
                .and_then(Value::as_str)
                .or_else(|| repo.get("updated_at").and_then(Value::as_str))
                .unwrap_or("")
                .to_string();
        }
        if existing.default_branch == "main" {
            if let Some(branch) = repo.get("default_branch").and_then(Value::as_str) {
                existing.default_branch = branch.to_string();
            }
        }
        return Some(());
    }
    let mut parts = full_name.splitn(2, '/');
    let owner_default = parts.next().unwrap_or("");
    let repo_default = parts.next().unwrap_or("");
    let topics = repo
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
    let license = repo
        .get("license")
        .and_then(|value| value.get("spdx_id"))
        .and_then(Value::as_str)
        .filter(|value| *value != "NOASSERTION")
        .unwrap_or("")
        .to_string();
    let candidate = RawCandidate {
        full_name: full_name.to_string(),
        owner: repo
            .get("owner")
            .and_then(|value| value.get("login"))
            .and_then(Value::as_str)
            .unwrap_or(owner_default)
            .to_string(),
        repo: repo
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(repo_default)
            .to_string(),
        url: repo
            .get("html_url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        description: repo
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        topics,
        stars: repo
            .get("stargazers_count")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        forks: repo.get("forks_count").and_then(Value::as_u64).unwrap_or(0),
        language: repo
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string(),
        license,
        updated_at: repo
            .get("pushed_at")
            .and_then(Value::as_str)
            .or_else(|| repo.get("updated_at").and_then(Value::as_str))
            .unwrap_or("")
            .to_string(),
        default_branch: repo
            .get("default_branch")
            .and_then(Value::as_str)
            .unwrap_or("main")
            .trim()
            .to_string(),
        archived: repo
            .get("archived")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        lane_hits: Vec::new(),
        code_paths: Vec::new(),
    };
    let url = if candidate.url.is_empty() {
        format!("https://github.com/{full_name}")
    } else {
        candidate.url
    };
    map.insert(key, RawCandidate { url, ..candidate });
    Some(())
}

fn rate_error(token: &str, status: u16) -> String {
    if token.is_empty() {
        format!("GitHub 匿名搜索限速（HTTP {status}，建议配置 GitHub Token 提升配额）")
    } else {
        format!("GitHub 搜索限速（HTTP {status}）")
    }
}

fn execute_lane(
    lane: &Lane,
    token: &str,
    candidates: &mut HashMap<String, RawCandidate>,
) -> (LaneSummary, bool, Option<RateLimit>) {
    let per_page = lane.per_page.unwrap_or(20);
    if lane.api == "code" {
        let url = format!(
            "{}/search/code?q={}&per_page={}",
            api_base(),
            encode_uri_component(&lane.q),
            per_page
        );
        let (status, data, rate) = fetch_json(&url, token, 9);
        if !(200..300).contains(&status) {
            let rate_limited = status == 403 || status == 429;
            let error = if rate_limited {
                rate_error(token, status)
            } else if status == 0 {
                "fetch failed".to_string()
            } else {
                format!("HTTP {status}")
            };
            return (
                LaneSummary {
                    id: lane.id.clone(),
                    api: lane.api.clone(),
                    q: lane.q.clone(),
                    label: lane.label.clone(),
                    count: 0,
                    error: Some(error),
                },
                rate_limited,
                rate,
            );
        }
        let items = data
            .as_ref()
            .and_then(|value| value.get("items"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut rank = 0usize;
        for item in &items {
            let Some(repo) = item.get("repository") else {
                continue;
            };
            if ensure_candidate(candidates, repo).is_none() {
                continue;
            }
            let Some(path) = item.get("path").and_then(Value::as_str) else {
                continue;
            };
            let full_name = repo.get("full_name").and_then(Value::as_str).unwrap_or("");
            let Some(candidate) = candidates.get_mut(&full_name.to_lowercase()) else {
                continue;
            };
            if !candidate.code_paths.iter().any(|value| value == path) {
                candidate.code_paths.push(path.to_string());
            }
            if !candidate.lane_hits.iter().any(|hit| hit.lane_id == lane.id) {
                candidate.lane_hits.push(LaneHit {
                    lane_id: lane.id.clone(),
                    api: "code".to_string(),
                    weight: lane.weight,
                    rank,
                    label: lane.label.clone(),
                });
                rank += 1;
            }
        }
        return (
            LaneSummary {
                id: lane.id.clone(),
                api: lane.api.clone(),
                q: lane.q.clone(),
                label: lane.label.clone(),
                count: items.len(),
                error: None,
            },
            false,
            rate,
        );
    }
    let sort = lane
        .sort
        .as_ref()
        .map(|sort| format!("&sort={sort}&order=desc"))
        .unwrap_or_default();
    let url = format!(
        "{}/search/repositories?q={}&per_page={}{sort}",
        api_base(),
        encode_uri_component(&lane.q),
        per_page
    );
    let (status, data, rate) = fetch_json(&url, token, 9);
    if !(200..300).contains(&status) {
        let rate_limited = status == 403 || status == 429;
        let error = if rate_limited {
            rate_error(token, status)
        } else if status == 0 {
            "fetch failed".to_string()
        } else {
            format!("HTTP {status}")
        };
        return (
            LaneSummary {
                id: lane.id.clone(),
                api: lane.api.clone(),
                q: lane.q.clone(),
                label: lane.label.clone(),
                count: 0,
                error: Some(error),
            },
            rate_limited,
            rate,
        );
    }
    let items = data
        .as_ref()
        .and_then(|value| value.get("items"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for (rank, repo) in items.iter().enumerate() {
        if ensure_candidate(candidates, repo).is_some() {
            let full_name = repo.get("full_name").and_then(Value::as_str).unwrap_or("");
            if let Some(candidate) = candidates.get_mut(&full_name.to_lowercase()) {
                candidate.lane_hits.push(LaneHit {
                    lane_id: lane.id.clone(),
                    api: "repos".to_string(),
                    weight: lane.weight,
                    rank,
                    label: lane.label.clone(),
                });
            }
        }
    }
    (
        LaneSummary {
            id: lane.id.clone(),
            api: lane.api.clone(),
            q: lane.q.clone(),
            label: lane.label.clone(),
            count: items.len(),
            error: None,
        },
        false,
        rate,
    )
}

fn enrich_code_only(candidates: &mut HashMap<String, RawCandidate>, token: &str) {
    if token.is_empty() {
        return;
    }
    let missing = candidates
        .values()
        .filter(|candidate| {
            !candidate.code_paths.is_empty()
                && candidate.stars == 0
                && candidate.updated_at.is_empty()
        })
        .take(6)
        .map(|candidate| (candidate.owner.clone(), candidate.repo.clone()))
        .collect::<Vec<_>>();
    for (owner, repo) in missing {
        let (status, data, _) = fetch_json(&repo_url(&owner, &repo), token, 5);
        if (200..300).contains(&status) {
            if let Some(data) = data {
                let _ = ensure_candidate(candidates, &data);
            }
        }
    }
}

fn cache_key(
    query: &str,
    kind: &str,
    language: &str,
    limit: usize,
    include_code: bool,
    auth: &str,
) -> String {
    json!([
        auth,
        kind,
        language.to_lowercase(),
        if include_code { 1 } else { 0 },
        limit,
        query.trim().to_lowercase()
    ])
    .to_string()
}

fn cached_result(key: &str) -> Option<SearchResult> {
    let mut cache = cache().lock().ok()?;
    let now = Instant::now();
    cache.retain(|entry| entry.expires > now);
    cache
        .iter()
        .rev()
        .find(|entry| entry.key == key)
        .map(|entry| {
            let mut result = entry.result.clone();
            result.cached = true;
            result
        })
}

fn put_cache(key: String, result: &SearchResult) {
    let Ok(mut cache) = cache().lock() else {
        return;
    };
    if cache.len() >= CACHE_MAX {
        cache.remove(0);
    }
    cache.push(CacheEntry {
        key,
        expires: Instant::now() + Duration::from_millis(CACHE_TTL_MS as u64),
        result: result.clone(),
    });
}

fn search(options: &Value) -> Result<SearchResult, String> {
    let started = Instant::now();
    let query = options
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let kind = options
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .to_string();
    let language = options
        .get("language")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let limit = (js_number(options.get("limit")).max(1.0) as usize).min(20);
    let token = resolve_token(options);
    let auth_mode = if token.is_empty() {
        "anonymous"
    } else {
        "token"
    };
    let include_code = options
        .get("includeCode")
        .and_then(Value::as_bool)
        .unwrap_or(!token.is_empty());
    let key = cache_key(&query, &kind, &language, limit, include_code, auth_mode);
    if let Some(mut hit) = cached_result(&key) {
        hit.elapsed_ms = started.elapsed().as_millis() as u64;
        return Ok(hit);
    }
    let plan = plan_search(
        &query,
        Some(&kind),
        if language.is_empty() {
            None
        } else {
            Some(&language)
        },
        !token.is_empty(),
        Some(include_code),
    );
    let mut candidates: HashMap<String, RawCandidate> = HashMap::new();
    let mut lanes_run = Vec::new();
    let mut warnings = Vec::new();
    let mut rate_limited = false;
    let mut last_rate_limit: Option<RateLimit> = None;

    if let Some(direct) = &plan.direct_repo {
        let mut parts = direct.splitn(2, '/');
        let owner = parts.next().unwrap_or("");
        let repo = parts.next().unwrap_or("");
        let (status, data, rate) = fetch_json(&repo_url(owner, repo), &token, 9);
        if let Some(rate) = rate {
            last_rate_limit = Some(rate);
        }
        if (200..300).contains(&status) {
            if let Some(data) = data {
                if ensure_candidate(&mut candidates, &data).is_some() {
                    if let Some(candidate) = candidates.get_mut(&direct.to_lowercase()) {
                        candidate.lane_hits.push(LaneHit {
                            lane_id: "direct-repo".to_string(),
                            api: "repos".to_string(),
                            weight: 2.0,
                            rank: 0,
                            label: "精准仓库直达".to_string(),
                        });
                    }
                    lanes_run.push(LaneSummary {
                        id: "direct-repo".to_string(),
                        api: "repos".to_string(),
                        q: direct.clone(),
                        label: "精准仓库直达".to_string(),
                        count: 1,
                        error: None,
                    });
                }
            }
        } else {
            if status == 403 || status == 429 {
                rate_limited = true;
            }
            let error = if status == 0 {
                "fetch failed".to_string()
            } else {
                format!("HTTP {status}")
            };
            lanes_run.push(LaneSummary {
                id: "direct-repo".to_string(),
                api: "repos".to_string(),
                q: direct.clone(),
                label: "精准仓库直达".to_string(),
                count: 0,
                error: Some(error.clone()),
            });
            warnings.push(format!("未找到仓库 {direct}（{error}）"));
        }
    } else {
        for lane in &plan.lanes {
            let (summary, limited, rate) = execute_lane(lane, &token, &mut candidates);
            lanes_run.push(summary);
            if limited {
                rate_limited = true;
            }
            if rate.is_some() {
                last_rate_limit = rate;
            }
        }
        if candidates.len() < 3 && !rate_limited {
            let relaxed = plan
                .english_terms
                .first()
                .cloned()
                .or_else(|| plan.cjk_terms.first().cloned());
            if let Some(term) = relaxed {
                if term.to_lowercase() != plan.normalized.to_lowercase() {
                    let suffix = match plan.inferred_kind.as_str() {
                        "mcp" => " mcp",
                        "skill" => " skill",
                        "plugin" => " plugin",
                        _ => "",
                    };
                    let lane = Lane {
                        id: "fuzzy-fallback".to_string(),
                        api: "repos".to_string(),
                        q: format!("{term}{suffix}"),
                        weight: 0.85,
                        label: "宽泛模糊兜底".to_string(),
                        sort: None,
                        per_page: Some(20),
                    };
                    let (summary, limited, rate) = execute_lane(&lane, &token, &mut candidates);
                    lanes_run.push(summary);
                    if limited {
                        rate_limited = true;
                    }
                    if rate.is_some() {
                        last_rate_limit = rate;
                    }
                }
            }
        }
        enrich_code_only(&mut candidates, &token);
    }

    if token.is_empty() && matches!(kind.as_str(), "skill" | "mcp" | "plugin") {
        warnings.push(
            "未配置 GitHub Token：已跳过代码级检索（如 SKILL.md / package.json），建议在设置中配置以获得更全更准的结果".to_string(),
        );
    }
    if rate_limited {
        warnings.push(if token.is_empty() {
            "已触及 GitHub 匿名限速（10 次/分钟），配置 GitHub Token 可提升至 30 次/分钟 + 5,000 次/小时".to_string()
        } else {
            "已触及 GitHub 搜索速率上限，稍后重试即可恢复".to_string()
        });
    }
    let mut raw_candidates = candidates.into_values().collect::<Vec<_>>();
    raw_candidates.sort_by(|a, b| a.full_name.cmp(&b.full_name));
    let hits = rank_candidates(&raw_candidates, &plan, limit);
    let result = SearchResult {
        query: query.clone(),
        kind: kind.clone(),
        auth_mode: auth_mode.to_string(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        cached: false,
        corrections: plan
            .corrections
            .iter()
            .map(|correction| (correction.from.clone(), correction.to.clone()))
            .collect(),
        translations: plan
            .translations
            .iter()
            .map(|translation| (translation.from.clone(), translation.to.clone()))
            .collect(),
        lanes_run,
        rate_limited,
        rate_limit: last_rate_limit,
        warnings,
        hits,
    };
    if !result.rate_limited && !result.hits.is_empty() {
        put_cache(key, &result);
    }
    Ok(result)
}

pub fn search_tool(args: &Value, _workspace_root: &Path) -> ToolResult {
    let query = arg_string(args, "query").trim().to_string();
    if query.is_empty() {
        return ToolResult::error("query is required");
    }
    let raw_kind = args
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("all")
        .trim()
        .to_lowercase();
    let kind = if matches!(
        raw_kind.as_str(),
        "all" | "skill" | "mcp" | "plugin" | "project"
    ) {
        raw_kind
    } else {
        "all".to_string()
    };
    let language = args
        .get("language")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let limit = search_limit(args.get("limit"));
    let include_code = args.get("includeCode").and_then(Value::as_bool);
    let options = json!({
        "query": query,
        "kind": kind,
        "language": language,
        "limit": limit,
        "includeCode": include_code,
        "__configDir": args.get("__configDir").cloned(),
    });
    match search(&options) {
        Ok(result) => ToolResult::json(&search_json(&result)),
        Err(error) => ToolResult::error(error),
    }
}
