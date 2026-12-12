//! Pure GitHub discovery planner: dictionaries, typo correction, CN→EN
//! expansion, concept extraction and lane construction. No network or FS.

use regex::Regex;
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

const GLUED_SUFFIXES: &[&str] = &[
    "mcp", "skill", "skills", "plugin", "plugins", "server", "cli",
];
const RESERVED_GITHUB_ROOTS: &[&str] = &[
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

#[derive(Deserialize)]
struct NoiseSpec {
    source: String,
    flags: String,
}

#[derive(Deserialize)]
struct DictData {
    cn_en: Vec<(String, Vec<String>)>,
    alias: HashMap<String, Vec<String>>,
    category: HashMap<String, String>,
    canonical: Vec<String>,
    official: Vec<String>,
    noise: Vec<NoiseSpec>,
    stop: Vec<String>,
}

struct Dict {
    cn_en: Vec<(String, Vec<String>)>,
    alias: HashMap<String, Vec<String>>,
    category: HashMap<String, String>,
    canonical: Vec<String>,
    official: HashSet<String>,
    noise: Vec<Regex>,
    stop: HashSet<String>,
}

static DICT: OnceLock<Dict> = OnceLock::new();

fn dict() -> &'static Dict {
    DICT.get_or_init(|| {
        let raw = include_str!("github_dictionary.json");
        let data: DictData = serde_json::from_str(raw).expect("github dictionary JSON");
        let mut cn_en = data.cn_en;
        cn_en.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()));
        let noise = data
            .noise
            .iter()
            .map(|spec| {
                let pattern = if spec.flags.contains('i') {
                    format!("(?i){}", spec.source)
                } else {
                    spec.source.clone()
                };
                Regex::new(&pattern).expect("noise regex")
            })
            .collect();
        Dict {
            cn_en,
            alias: data.alias,
            category: data.category,
            canonical: data.canonical,
            official: data.official.into_iter().collect(),
            noise,
            stop: data.stop.into_iter().collect(),
        }
    })
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("static regex")
}

fn cjk_boundary_a() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| re(r"([\u3400-\u9fff])([A-Za-z0-9])"))
}

fn cjk_boundary_b() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| re(r"([A-Za-z0-9])([\u3400-\u9fff])"))
}

fn camel_lower() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| re(r"([a-z0-9])([A-Z])"))
}

fn camel_upper() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| re(r"([A-Z]+)([A-Z][a-z])"))
}

fn token_split() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| re(r##"[\s,;|/\\:：，。！？、()（）\[\]{}<>"'`~]+"##))
}

fn is_cjk(text: &str) -> bool {
    text.chars()
        .any(|ch| ('\u{3400}'..='\u{9fff}').contains(&ch))
}

fn unique(items: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let key = item.to_lowercase();
        if key.is_empty() || !seen.insert(key) {
            continue;
        }
        out.push(item.clone());
    }
    out
}

fn damerau(a: &str, b: &str, max_dist: usize) -> usize {
    let a = a.chars().collect::<Vec<_>>();
    let b = b.chars().collect::<Vec<_>>();
    if a == b {
        return 0;
    }
    let al = a.len();
    let bl = b.len();
    if al.abs_diff(bl) > max_dist {
        return max_dist + 1;
    }
    if al == 0 {
        return bl;
    }
    if bl == 0 {
        return al;
    }
    let mut dp = vec![vec![0usize; bl + 1]; al + 1];
    for (i, row) in dp.iter_mut().enumerate() {
        row[0] = i;
    }
    for j in 0..=bl {
        dp[0][j] = j;
    }
    for i in 1..=al {
        let mut row_min = max_dist + 1;
        for j in 1..=bl {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut val = (dp[i - 1][j] + 1)
                .min(dp[i][j - 1] + 1)
                .min(dp[i - 1][j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                val = val.min(dp[i - 2][j - 2] + 1);
            }
            dp[i][j] = val;
            row_min = row_min.min(val);
        }
        if row_min > max_dist {
            return max_dist + 1;
        }
    }
    dp[al][bl]
}

fn bigram_dice(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let a = a.chars().collect::<Vec<_>>();
    let b = b.chars().collect::<Vec<_>>();
    if a.len() < 2 || b.len() < 2 {
        return 0.0;
    }
    let mut counts: HashMap<(char, char), usize> = HashMap::new();
    for pair in a.windows(2) {
        *counts.entry((pair[0], pair[1])).or_insert(0) += 1;
    }
    let mut shared = 0usize;
    for pair in b.windows(2) {
        let key = (pair[0], pair[1]);
        let remaining = counts.get(&key).copied().unwrap_or(0);
        if remaining > 0 {
            shared += 1;
            counts.insert(key, remaining - 1);
        }
    }
    (2.0 * shared as f64) / ((a.len() - 1 + b.len() - 1) as f64)
}

pub fn bigram_dice_public(a: &str, b: &str) -> f64 {
    bigram_dice(a, b)
}

pub fn damerau_levenshtein(a: &str, b: &str, max_dist: usize) -> usize {
    damerau(a, b, max_dist)
}

fn correct_typo(word: &str) -> Option<String> {
    let data = dict();
    let lower = word.to_lowercase();
    let len = lower.chars().count();
    if len < 4
        || data.canonical.iter().any(|item| *item == lower)
        || data.alias.contains_key(&lower)
        || data.category.contains_key(&lower)
    {
        return None;
    }
    let max_dist = if len >= 6 { 2 } else { 1 };
    let mut best: Option<String> = None;
    let mut best_score = -1.0_f64;
    let lower_chars = lower.chars().collect::<Vec<_>>();
    for cand in &data.canonical {
        let cand_chars = cand.chars().collect::<Vec<_>>();
        if cand_chars.len().abs_diff(lower_chars.len()) > max_dist {
            continue;
        }
        if len <= 5
            && cand_chars.first() != lower_chars.first()
            && cand_chars.last() != lower_chars.last()
        {
            continue;
        }
        let dist = damerau(&lower, cand, max_dist);
        if dist > max_dist {
            continue;
        }
        let dice = bigram_dice(&lower, cand);
        if dist == 2 && dice < 0.55 {
            continue;
        }
        let score = (max_dist + 1 - dist) as f64 * 2.0
            + dice
            + if cand_chars.first() == lower_chars.first() {
                0.3
            } else {
                0.0
            };
        if score > best_score {
            best_score = score;
            best = Some(cand.clone());
        }
    }
    best
}

fn split_glued(token: &str) -> Vec<String> {
    let data = dict();
    if data.canonical.iter().any(|item| *item == token)
        || data.alias.contains_key(token)
        || data.category.contains_key(token)
    {
        return vec![token.to_string()];
    }
    for suffix in GLUED_SUFFIXES {
        if token.len() >= suffix.len() + 3 && token.ends_with(suffix) {
            let stem = &token[..token.len() - suffix.len()];
            return vec![stem.to_string(), (*suffix).to_string()];
        }
        if token.len() >= suffix.len() + 3 && token.starts_with(suffix) {
            let rest = &token[suffix.len()..];
            if rest.len() >= 3 {
                return vec![(*suffix).to_string(), rest.to_string()];
            }
        }
    }
    vec![token.to_string()]
}

pub fn tokenize_query(raw: &str) -> Vec<String> {
    let with_boundaries = cjk_boundary_b()
        .replace_all(&cjk_boundary_a().replace_all(raw, "$1 $2"), "$1 $2")
        .to_string();
    let with_boundaries = camel_upper()
        .replace_all(
            &camel_lower().replace_all(&with_boundaries, "$1 $2"),
            "$1 $2",
        )
        .to_string();
    let mut out = Vec::new();
    for token in token_split().split(&with_boundaries) {
        let token = token.trim();
        if token.is_empty() {
            continue;
        }
        let lower = token.to_lowercase();
        if is_cjk(&lower) {
            out.push(lower);
            continue;
        }
        if (lower.contains('-') || lower.contains('_'))
            && !dict().canonical.iter().any(|item| *item == lower)
            && !dict().category.contains_key(&lower)
        {
            for part in lower.split(['-', '_']) {
                if !part.is_empty() {
                    out.extend(split_glued(part));
                }
            }
            continue;
        }
        out.extend(split_glued(&lower));
    }
    out
}

#[derive(Clone, Debug)]
pub struct Translation {
    pub from: String,
    pub to: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Correction {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug)]
#[allow(dead_code)] // `source` is kept for parity with the TS concept object.
pub struct Concept {
    pub source: String,
    pub variants: Vec<String>,
    pub is_category_word: bool,
}

#[derive(Clone, Debug)]
pub struct Lane {
    pub id: String,
    pub api: String,
    pub q: String,
    pub weight: f64,
    pub label: String,
    pub sort: Option<String>,
    pub per_page: Option<usize>,
}

#[derive(Clone, Debug)]
#[allow(dead_code)] // `raw`/`kind` mirror the TS plan object.
pub struct Plan {
    pub raw: String,
    pub normalized: String,
    pub kind: String,
    pub inferred_kind: String,
    pub direct_repo: Option<String>,
    pub concepts: Vec<Concept>,
    pub english_terms: Vec<String>,
    pub cjk_terms: Vec<String>,
    pub corrections: Vec<Correction>,
    pub translations: Vec<Translation>,
    pub lanes: Vec<Lane>,
}

pub fn extract_direct_repo(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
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
    if RESERVED_GITHUB_ROOTS.contains(&owner.to_ascii_lowercase().as_str()) {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

pub fn plan_search(
    query: &str,
    kind: Option<&str>,
    language: Option<&str>,
    has_token: bool,
    include_code: Option<bool>,
) -> Plan {
    let raw = query.trim().to_string();
    let requested_kind = kind.unwrap_or("all").to_string();
    let direct_repo = extract_direct_repo(&raw);
    let raw_tokens = tokenize_query(&raw);
    let mut corrections = Vec::new();
    let mut translations = Vec::new();
    let mut concepts = Vec::new();
    let mut english_terms = Vec::new();
    let mut cjk_terms = Vec::new();
    let mut inferred_category: Option<String> = None;

    for token in raw_tokens {
        if dict().stop.contains(&token) {
            continue;
        }
        if is_cjk(&token) {
            if let Some(category) = dict().category.get(&token) {
                inferred_category.get_or_insert_with(|| category.clone());
                concepts.push(Concept {
                    source: token.clone(),
                    variants: vec![token, category.clone()],
                    is_category_word: true,
                });
                continue;
            }
            let (expanded_translations, remainder) = expand_cjk_chunk(&token);
            if !expanded_translations.is_empty() {
                for translation in expanded_translations {
                    if let Some(category) = dict().category.get(&translation.from) {
                        inferred_category.get_or_insert_with(|| category.clone());
                        let mut variants = vec![translation.from.clone()];
                        variants.extend(translation.to.clone());
                        concepts.push(Concept {
                            source: translation.from.clone(),
                            variants: unique(&variants),
                            is_category_word: true,
                        });
                        continue;
                    }
                    translations.push(translation.clone());
                    cjk_terms.push(translation.from.clone());
                    let primary_count =
                        if translation.from.chars().count() >= 4 && translation.to.len() >= 2 {
                            2
                        } else {
                            1
                        };
                    for item in translation.to.iter().take(primary_count) {
                        english_terms.push(item.clone());
                    }
                    let mut variants = vec![translation.from.clone()];
                    variants.extend(translation.to.clone());
                    concepts.push(Concept {
                        source: translation.from.clone(),
                        variants: unique(&variants),
                        is_category_word: false,
                    });
                }
                if !remainder.is_empty() && !dict().stop.contains(&remainder) {
                    if let Some(category) = dict().category.get(&remainder) {
                        inferred_category.get_or_insert_with(|| category.clone());
                    } else {
                        cjk_terms.push(remainder.clone());
                        concepts.push(Concept {
                            source: remainder.clone(),
                            variants: vec![remainder],
                            is_category_word: false,
                        });
                    }
                }
            } else if is_cjk(&token) {
                cjk_terms.push(token.clone());
                concepts.push(Concept {
                    source: token.clone(),
                    variants: vec![token],
                    is_category_word: false,
                });
            }
            continue;
        }

        if let Some(category) = dict().category.get(&token) {
            inferred_category.get_or_insert_with(|| category.clone());
            let mut variants = vec![token.clone()];
            if let Some(aliases) = dict().alias.get(&token) {
                variants.extend(aliases.clone());
            }
            concepts.push(Concept {
                source: token,
                variants: unique(&variants),
                is_category_word: true,
            });
            continue;
        }

        let fixed = correct_typo(&token);
        let canonical = fixed.clone().unwrap_or(token.clone());
        if let Some(fixed) = &fixed {
            corrections.push(Correction {
                from: token.clone(),
                to: fixed.clone(),
            });
        }
        let aliases = dict().alias.get(&canonical).cloned().unwrap_or_default();
        english_terms.push(canonical.clone());
        let mut variants = vec![canonical.clone()];
        variants.extend(aliases);
        if fixed.is_some() {
            variants.push(token);
        }
        concepts.push(Concept {
            source: canonical,
            variants: unique(&variants),
            is_category_word: false,
        });
    }

    let dedup_english = unique(&english_terms);
    let dedup_cjk = unique(&cjk_terms);
    let effective_kind = if requested_kind != "all" {
        requested_kind.clone()
    } else {
        inferred_category.unwrap_or_else(|| "all".to_string())
    };
    let lang_qual =
        if let Some(language) = language.map(str::trim).filter(|value| !value.is_empty()) {
            let cleaned: String = language
                .chars()
                .filter(|ch| ch.is_ascii_alphanumeric() || "+#._-".contains(*ch))
                .collect();
            format!(" language:{cleaned}")
        } else {
            String::new()
        };
    let lanes = build_lanes(
        &raw,
        direct_repo.as_deref(),
        &effective_kind,
        &dedup_english,
        &dedup_cjk,
        &lang_qual,
        has_token,
        include_code.unwrap_or(has_token),
    );
    let normalized = {
        let mut terms = dedup_english.clone();
        terms.extend(dedup_cjk.clone());
        if terms.is_empty() {
            raw.clone()
        } else {
            terms.join(" ")
        }
    };

    Plan {
        raw,
        normalized,
        kind: requested_kind,
        inferred_kind: effective_kind,
        direct_repo,
        concepts,
        english_terms: dedup_english,
        cjk_terms: dedup_cjk,
        corrections,
        translations,
        lanes,
    }
}

fn expand_cjk_chunk(chunk: &str) -> (Vec<Translation>, String) {
    let mut translations = Vec::new();
    let mut rest = chunk.to_string();
    for (cn, english) in &dict().cn_en {
        if !rest.contains(cn) {
            continue;
        }
        translations.push(Translation {
            from: cn.clone(),
            to: english.clone(),
        });
        rest = rest.replace(cn, " ");
    }
    (
        translations,
        rest.split_whitespace().collect::<Vec<_>>().join(""),
    )
}

fn build_lanes(
    raw: &str,
    direct_repo: Option<&str>,
    kind: &str,
    english_terms: &[String],
    cjk_terms: &[String],
    lang_qual: &str,
    has_token: bool,
    include_code: bool,
) -> Vec<Lane> {
    if direct_repo.is_some() {
        return Vec::new();
    }
    let core_en = english_terms
        .iter()
        .take(4)
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    let primary_en = english_terms.first().cloned().unwrap_or_default();
    let second_en = english_terms.get(1).cloned().unwrap_or_default();
    let pair_en = [primary_en.clone(), second_en]
        .into_iter()
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let raw_cjk = cjk_terms
        .iter()
        .take(3)
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    let base_query = if !core_en.trim().is_empty() {
        core_en.clone()
    } else if !raw_cjk.trim().is_empty() {
        raw_cjk.clone()
    } else {
        raw.to_string()
    };
    let mut lanes = Vec::new();
    let mut add = |lane: Lane| {
        let q = lane.q.trim().to_string();
        if q.is_empty() {
            return;
        }
        if lanes.iter().any(|existing: &Lane| {
            existing.api == lane.api && existing.q.to_lowercase() == q.to_lowercase()
        }) {
            return;
        }
        lanes.push(Lane { q, ..lane });
    };

    match kind {
        "mcp" => {
            add(Lane {
                id: "mcp-main".into(),
                api: "repos".into(),
                q: format!("{base_query} mcp{lang_qual}"),
                weight: 1.38,
                label: "MCP 主检索".into(),
                sort: None,
                per_page: Some(20),
            });
            if !primary_en.is_empty() {
                add(Lane {
                    id: "mcp-topic".into(),
                    api: "repos".into(),
                    q: format!("{pair_en} topic:mcp-server{lang_qual}"),
                    weight: 1.3,
                    label: "MCP Topic".into(),
                    sort: None,
                    per_page: Some(20),
                });
            }
            if has_token && include_code && !primary_en.is_empty() {
                add(Lane {
                    id: "mcp-code-sdk".into(),
                    api: "code".into(),
                    q: format!("\"@modelcontextprotocol/sdk\" {primary_en} filename:package.json"),
                    weight: 1.15,
                    label: "MCP SDK 代码检索".into(),
                    sort: None,
                    per_page: Some(15),
                });
            }
            if has_token && !primary_en.is_empty() {
                add(Lane {
                    id: "mcp-name".into(),
                    api: "repos".into(),
                    q: format!("{primary_en} mcp in:name,description{lang_qual}"),
                    weight: 1.1,
                    label: "MCP 名称/描述检索".into(),
                    sort: None,
                    per_page: Some(15),
                });
            }
        }
        "skill" => {
            if has_token && include_code {
                add(Lane {
                    id: "skill-code-md".into(),
                    api: "code".into(),
                    q: format!(
                        "filename:SKILL.md {}",
                        if pair_en.is_empty() {
                            &base_query
                        } else {
                            &pair_en
                        }
                    ),
                    weight: 1.55,
                    label: "SKILL.md 代码直检".into(),
                    sort: None,
                    per_page: Some(20),
                });
            }
            add(Lane {
                id: "skill-topic".into(),
                api: "repos".into(),
                q: format!(
                    "{} topic:agent-skills{lang_qual}",
                    if pair_en.is_empty() {
                        base_query.clone()
                    } else {
                        pair_en.clone()
                    }
                ),
                weight: 1.35,
                label: "Agent Skills Topic".into(),
                sort: None,
                per_page: Some(20),
            });
            add(Lane {
                id: "skill-main".into(),
                api: "repos".into(),
                q: format!("{base_query} \"SKILL.md\" claude{lang_qual}"),
                weight: 1.25,
                label: "Skill 仓库主检索".into(),
                sort: None,
                per_page: Some(20),
            });
            if has_token {
                add(Lane {
                    id: "skill-claude-topic".into(),
                    api: "repos".into(),
                    q: format!(
                        "{} claude skills{lang_qual}",
                        if pair_en.is_empty() {
                            base_query.clone()
                        } else {
                            pair_en.clone()
                        }
                    ),
                    weight: 1.05,
                    label: "Claude Skills 扩展".into(),
                    sort: None,
                    per_page: Some(15),
                });
            }
        }
        "plugin" => {
            add(Lane {
                id: "plugin-main".into(),
                api: "repos".into(),
                q: format!("{base_query} claude plugin{lang_qual}"),
                weight: 1.3,
                label: "Agent 插件主检索".into(),
                sort: None,
                per_page: Some(20),
            });
            add(Lane {
                id: "plugin-topic".into(),
                api: "repos".into(),
                q: format!(
                    "{} topic:claude-code-plugin{lang_qual}",
                    if pair_en.is_empty() {
                        base_query.clone()
                    } else {
                        pair_en.clone()
                    }
                ),
                weight: 1.25,
                label: "Plugin Topic".into(),
                sort: None,
                per_page: Some(20),
            });
            if has_token && include_code && !primary_en.is_empty() {
                add(Lane {
                    id: "plugin-code".into(),
                    api: "code".into(),
                    q: format!("{primary_en} filename:plugin.json"),
                    weight: 1.1,
                    label: "plugin.json 代码检索".into(),
                    sort: None,
                    per_page: Some(15),
                });
            }
            if has_token {
                add(Lane {
                    id: "plugin-mcp".into(),
                    api: "repos".into(),
                    q: format!("{base_query} agent plugin mcp{lang_qual}"),
                    weight: 1.05,
                    label: "插件/MCP 联合检索".into(),
                    sort: None,
                    per_page: Some(15),
                });
            }
        }
        "project" => {
            add(Lane {
                id: "project-main".into(),
                api: "repos".into(),
                q: format!("{base_query}{lang_qual}"),
                weight: 1.3,
                label: "项目主检索".into(),
                sort: None,
                per_page: Some(20),
            });
            if !core_en.is_empty() {
                add(Lane {
                    id: "project-name-desc".into(),
                    api: "repos".into(),
                    q: format!("{core_en} in:name,description{lang_qual}"),
                    weight: 1.2,
                    label: "名称/描述精准检索".into(),
                    sort: None,
                    per_page: Some(20),
                });
            }
            if !raw_cjk.is_empty() && !core_en.is_empty() && has_token {
                add(Lane {
                    id: "project-cjk".into(),
                    api: "repos".into(),
                    q: format!("{raw_cjk}{lang_qual}"),
                    weight: 0.9,
                    label: "中文原词补充".into(),
                    sort: None,
                    per_page: Some(12),
                });
            }
        }
        _ => {
            add(Lane {
                id: "all-main".into(),
                api: "repos".into(),
                q: format!("{base_query}{lang_qual}"),
                weight: 1.25,
                label: "综合主检索".into(),
                sort: None,
                per_page: Some(20),
            });
            add(Lane {
                id: "all-mcp".into(),
                api: "repos".into(),
                q: format!(
                    "{} mcp{lang_qual}",
                    if pair_en.is_empty() {
                        base_query.clone()
                    } else {
                        pair_en.clone()
                    }
                ),
                weight: 1.15,
                label: "MCP 生态路".into(),
                sort: None,
                per_page: Some(15),
            });
            if has_token && include_code && !primary_en.is_empty() {
                add(Lane {
                    id: "all-skill-code".into(),
                    api: "code".into(),
                    q: format!("filename:SKILL.md {primary_en}"),
                    weight: 1.2,
                    label: "SKILL.md 代码路".into(),
                    sort: None,
                    per_page: Some(12),
                });
            } else if has_token {
                add(Lane {
                    id: "all-skill".into(),
                    api: "repos".into(),
                    q: format!(
                        "{} topic:agent-skills{lang_qual}",
                        if pair_en.is_empty() {
                            base_query.clone()
                        } else {
                            pair_en.clone()
                        }
                    ),
                    weight: 1.05,
                    label: "Skill 生态路".into(),
                    sort: None,
                    per_page: Some(12),
                });
            }
        }
    }
    lanes
}

pub fn is_official_org(owner: &str) -> bool {
    dict().official.contains(&owner.to_ascii_lowercase())
}

pub fn is_noise(haystack: &str) -> bool {
    dict().noise.iter().any(|re| re.is_match(haystack))
}
