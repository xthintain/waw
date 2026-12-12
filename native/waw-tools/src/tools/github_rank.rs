//! Pure GitHub discovery fusion: classify candidates, score fields, suppress
//! noise, and fuse multi-lane RRF into the final ranked hits.

use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};

use super::github_plan::{is_noise, is_official_org, tokenize_query, Concept, Plan};

const RRF_K: f64 = 20.0;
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

#[derive(Clone, Debug)]
#[allow(dead_code)] // `api`/`label` mirror the TS lane hit object.
pub struct LaneHit {
    pub lane_id: String,
    pub api: String,
    pub weight: f64,
    pub rank: usize,
    pub label: String,
}

#[derive(Clone, Debug, Default)]
pub struct RawCandidate {
    pub full_name: String,
    pub owner: String,
    pub repo: String,
    pub url: String,
    pub description: String,
    pub topics: Vec<String>,
    pub stars: u64,
    pub forks: u64,
    pub language: String,
    pub license: String,
    pub updated_at: String,
    pub default_branch: String,
    pub archived: bool,
    pub lane_hits: Vec<LaneHit>,
    pub code_paths: Vec<String>,
}

#[derive(Clone, Debug)]
#[allow(dead_code)] // Mirrors the TS signal object even where the projection drops fields.
pub struct Signals {
    pub has_skill_md: bool,
    pub skill_paths: Vec<String>,
    pub mcp_hints: Vec<String>,
    pub plugin_hints: Vec<String>,
    pub official_org: bool,
    pub archived: bool,
    pub topics: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Classified {
    pub kind: String,
    pub secondary_kinds: Vec<String>,
    pub signals: Signals,
    pub confidence: HashMap<String, f64>,
}

#[derive(Clone, Debug)]
#[allow(dead_code)] // Mirrors the TS hit shape; only projection fields are serialized.
pub struct Hit {
    pub full_name: String,
    pub owner: String,
    pub repo: String,
    pub url: String,
    pub description: String,
    pub kind: String,
    pub secondary_kinds: Vec<String>,
    pub score: i64,
    pub stars: u64,
    pub forks: u64,
    pub language: String,
    pub license: String,
    pub updated_at: String,
    pub default_branch: String,
    pub match_reasons: Vec<String>,
    pub signals: Signals,
    pub install_ref: String,
    pub install_kind: String,
    pub install_command: Option<String>,
    pub skill_subdir: Option<String>,
}

fn clamp(value: f64, low: f64, high: f64) -> f64 {
    value.max(low).min(high)
}

fn has_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|ch: char| !ch.is_ascii_alphanumeric() && ch != '.')
        .any(|part| part.eq_ignore_ascii_case(word))
}

fn split_tokens(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    tokenize_query(text)
}

fn score_variant(variant: &str, field_raw: &str, field_tokens: &[String]) -> f64 {
    let variant = variant.to_lowercase();
    if variant.is_empty() || field_raw.is_empty() {
        return 0.0;
    }
    if field_tokens.iter().any(|token| *token == variant) {
        return 1.0;
    }
    let variant_chars = variant.chars().count();
    let has_cjk = variant
        .chars()
        .any(|ch| ('\u{3400}'..='\u{9fff}').contains(&ch));
    if field_raw.contains(&variant) {
        if variant_chars >= 3 || has_cjk {
            return 0.88;
        }
        for token in field_tokens {
            if token.starts_with(&variant) || token.ends_with(&variant) {
                return 0.78;
            }
        }
        return 0.45;
    }
    if variant_chars < 3 || has_cjk {
        return 0.0;
    }
    let max_dist = if variant_chars >= 6 { 2 } else { 1 };
    let mut best = 0.0_f64;
    for token in field_tokens {
        let token_chars = token.chars().count();
        if token_chars < 3 {
            continue;
        }
        if token.starts_with(&variant) || variant.starts_with(token) {
            let ratio =
                token_chars.min(variant_chars) as f64 / token_chars.max(variant_chars) as f64;
            if ratio >= 0.6 {
                best = best.max(0.82 * ratio + 0.1);
            }
        }
        if token_chars.abs_diff(variant_chars) <= max_dist {
            let dist = super::github_plan::damerau_levenshtein(&variant, token, max_dist);
            if dist == 1 {
                best = best.max(0.78);
            } else if dist == 2 && variant_chars >= 6 {
                best = best.max(0.62);
            }
        }
        let dice = super::github_plan::bigram_dice_public(&variant, token);
        if dice >= 0.52 {
            best = best.max(dice * 0.68);
        }
    }
    best
}

#[allow(dead_code)]
struct FieldMatch {
    score: f64,
    matched_name: bool,
    matched_topic: bool,
    matched_code: bool,
    matched_desc: bool,
}

fn field_fuzzy_score(candidate: &RawCandidate, concepts: &[Concept]) -> FieldMatch {
    let domain = concepts
        .iter()
        .filter(|concept| !concept.is_category_word)
        .cloned()
        .collect::<Vec<_>>();
    let active = if domain.is_empty() { concepts } else { &domain };
    if active.is_empty() {
        return FieldMatch {
            score: 0.5,
            matched_name: false,
            matched_topic: false,
            matched_code: false,
            matched_desc: false,
        };
    }
    let repo_raw = candidate.repo.to_lowercase();
    let owner_raw = candidate.owner.to_lowercase();
    let desc_raw = candidate.description.to_lowercase();
    let topics_raw = candidate.topics.join(" ").to_lowercase();
    let code_raw = candidate.code_paths.join(" ").to_lowercase();
    let repo_tokens = split_tokens(&candidate.repo);
    let owner_tokens = split_tokens(&candidate.owner);
    let desc_tokens = split_tokens(&candidate.description);
    let mut topic_tokens = Vec::new();
    for topic in &candidate.topics {
        topic_tokens.push(topic.to_lowercase());
        topic_tokens.extend(split_tokens(topic));
    }
    let code_tokens = split_tokens(&candidate.code_paths.join(" "));

    let mut total = 0.0;
    let mut covered = 0usize;
    let mut matched_name = false;
    let mut matched_topic = false;
    let mut matched_code = false;
    let mut matched_desc = false;
    for concept in active {
        let mut best = 0.0_f64;
        for variant in &concept.variants {
            let s_name = score_variant(variant, &repo_raw, &repo_tokens);
            let s_topic = score_variant(variant, &topics_raw, &topic_tokens) * 0.84;
            let s_code = score_variant(variant, &code_raw, &code_tokens) * 0.82;
            let s_desc = score_variant(variant, &desc_raw, &desc_tokens) * 0.72;
            let s_owner = score_variant(variant, &owner_raw, &owner_tokens) * 0.55;
            if s_name >= 0.7 {
                matched_name = true;
            }
            if s_topic >= 0.65 {
                matched_topic = true;
            }
            if s_code >= 0.6 {
                matched_code = true;
            }
            if s_desc >= 0.58 {
                matched_desc = true;
            }
            best = best
                .max(s_name)
                .max(s_topic)
                .max(s_code)
                .max(s_desc)
                .max(s_owner);
        }
        if best >= 0.45 {
            covered += 1;
        }
        total += best;
    }
    let average = total / active.len() as f64;
    let coverage = covered as f64 / active.len() as f64;
    FieldMatch {
        score: clamp(average * 0.68 + coverage * 0.32, 0.0, 1.0),
        matched_name,
        matched_topic,
        matched_code,
        matched_desc,
    }
}

fn suffix_stripped(path: &str) -> String {
    let lower = path.to_lowercase();
    if lower == "skill.md" {
        return String::new();
    }
    if lower.ends_with("/skill.md") {
        return path[..path.len() - "/SKILL.md".len()].to_string();
    }
    path.to_string()
}

fn classify(candidate: &RawCandidate) -> Classified {
    let name_lower = candidate.repo.to_lowercase();
    let name_tokens = tokenize_query(&candidate.repo);
    let token_set = name_tokens.iter().cloned().collect::<HashSet<_>>();
    let full_lower = candidate.full_name.to_lowercase();
    let desc_lower = candidate.description.to_lowercase();
    let topics_lower = candidate
        .topics
        .iter()
        .map(|topic| topic.to_lowercase())
        .collect::<Vec<_>>();
    let topics_flat = topics_lower.join(" ");
    let skill_paths = candidate
        .code_paths
        .iter()
        .filter(|path| {
            let lower = path.to_lowercase();
            lower.ends_with("/skill.md") || lower == "skill.md"
        })
        .cloned()
        .collect::<Vec<_>>();
    let has_skill_md = !skill_paths.is_empty() || has_word(&desc_lower, "skill.md");
    let mut mcp_hints = Vec::new();
    let mut plugin_hints = Vec::new();

    let mut skill_conf = 0.0;
    if !skill_paths.is_empty() {
        skill_conf += 0.9;
    } else if has_word(&desc_lower, "skill.md") {
        skill_conf += 0.65;
    }
    if topics_lower
        .iter()
        .any(|topic| SKILL_TOPICS.contains(&topic.as_str()))
    {
        skill_conf += 0.65;
    }
    if token_set.contains("skill")
        || token_set.contains("skills")
        || name_lower
            .split(['-', '_'])
            .any(|part| part == "skill" || part == "skills")
    {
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
        skill_conf += if ai { 0.58 } else { 0.15 };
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
        skill_conf += 0.55;
    }

    let mut mcp_conf = 0.0;
    if topics_lower
        .iter()
        .any(|topic| MCP_TOPICS.contains(&topic.as_str()))
    {
        mcp_conf += 0.72;
        mcp_hints.push("topic:mcp".to_string());
    }
    if name_lower.contains("mcp") {
        let exact = token_set.contains("mcp")
            || name_lower.split(['-', '_']).any(|part| part == "mcp")
            || name_lower.contains("mcpserver")
            || name_lower.contains("fastmcp");
        mcp_conf += if exact { 0.75 } else { 0.45 };
        mcp_hints.push("name:mcp".to_string());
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
        mcp_conf += 0.68;
        mcp_hints.push("desc:mcp".to_string());
    } else if has_word(&desc_lower, "mcp") {
        mcp_conf += 0.35;
        mcp_hints.push("desc:mcp".to_string());
    }
    if candidate.code_paths.iter().any(|path| {
        let lower = path.to_lowercase();
        lower.ends_with("/mcp.json")
            || lower == "mcp.json"
            || lower.ends_with("/server.json")
            || lower == "server.json"
            || lower.ends_with("/package.json")
            || lower == "package.json"
    }) && candidate
        .lane_hits
        .iter()
        .any(|hit| hit.lane_id.starts_with("mcp-code"))
    {
        mcp_conf += 0.7;
        mcp_hints.push("code:mcp-sdk".to_string());
    }

    let mut plugin_conf = 0.0;
    let plugin_code_files = candidate
        .code_paths
        .iter()
        .filter(|path| {
            let lower = path.to_lowercase();
            lower.ends_with(".plugin.mjs")
                || lower.ends_with("/plugin.json")
                || lower == "plugin.json"
        })
        .cloned()
        .collect::<Vec<_>>();
    if !plugin_code_files.is_empty() {
        plugin_conf += 0.85;
        plugin_hints.extend(plugin_code_files.iter().take(2).cloned());
    }
    if topics_lower
        .iter()
        .any(|topic| PLUGIN_TOPICS.contains(&topic.as_str()))
    {
        plugin_conf += 0.68;
        plugin_hints.push("topic:plugin".to_string());
    }
    if token_set.contains("plugin")
        || token_set.contains("plugins")
        || name_lower
            .split(['-', '_'])
            .any(|part| part == "plugin" || part == "plugins")
        || name_lower.contains("extension")
    {
        let ai = [
            "claude", "agent", "waw", "cursor", "codex", "opencode", "vscode", "mcp", "ai", "llm",
        ]
        .iter()
        .any(|word| {
            full_lower.contains(word) || desc_lower.contains(word) || topics_flat.contains(word)
        });
        plugin_conf += if ai { 0.6 } else { 0.32 };
        plugin_hints.push("name:plugin".to_string());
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
        plugin_conf += 0.55;
        plugin_hints.push("desc:plugin".to_string());
    }

    let mut confidence = HashMap::new();
    confidence.insert("skill".to_string(), clamp(skill_conf, 0.0, 1.5));
    confidence.insert("mcp".to_string(), clamp(mcp_conf, 0.0, 1.5));
    confidence.insert("plugin".to_string(), clamp(plugin_conf, 0.0, 1.5));
    confidence.insert("project".to_string(), 0.4);
    let mut scored = vec![
        ("skill".to_string(), confidence["skill"]),
        ("mcp".to_string(), confidence["mcp"]),
        ("plugin".to_string(), confidence["plugin"]),
    ];
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let kind = if scored[0].1 >= 0.5 {
        scored[0].0.clone()
    } else {
        "project".to_string()
    };
    let secondary_kinds = scored
        .iter()
        .filter(|(name, value)| name != &kind && *value >= 0.5)
        .map(|(name, _)| name.clone())
        .collect();
    let mut topics_seen = HashSet::new();
    let mut topics = Vec::new();
    for topic in topics_lower {
        if topics_seen.insert(topic.clone()) {
            topics.push(topic);
        }
    }
    Classified {
        kind,
        secondary_kinds,
        signals: Signals {
            has_skill_md,
            skill_paths: skill_paths.iter().take(6).cloned().collect(),
            mcp_hints: unique_strings(mcp_hints),
            plugin_hints: unique_strings(plugin_hints),
            official_org: is_official_org(&candidate.owner),
            archived: candidate.archived,
            topics: topics.into_iter().take(8).collect(),
        },
        confidence,
    }
}

fn unique_strings(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        if seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

fn is_awesome(candidate: &RawCandidate) -> bool {
    candidate.repo.to_lowercase().starts_with("awesome-")
        || candidate.repo.to_lowercase().starts_with("awesome_")
        || candidate
            .topics
            .iter()
            .any(|topic| matches!(topic.to_lowercase().as_str(), "awesome" | "awesome-list"))
        || candidate
            .description
            .to_lowercase()
            .contains("curated list of")
}

fn recency_bonus(updated_at: &str) -> f64 {
    let Ok(parsed) = DateTime::parse_from_rfc3339(updated_at) else {
        return 0.0;
    };
    let age_days = (Utc::now() - parsed.with_timezone(&Utc)).num_seconds() as f64 / 86_400.0;
    if age_days <= 45.0 {
        0.06
    } else if age_days <= 180.0 {
        0.03
    } else if age_days <= 365.0 {
        0.01
    } else if age_days > 1100.0 {
        -0.06
    } else {
        0.0
    }
}

fn derive_skill_subdir(skill_paths: &[String], concepts: &[Concept]) -> Option<String> {
    if skill_paths.is_empty() {
        return None;
    }
    let variants = concepts
        .iter()
        .filter(|concept| !concept.is_category_word)
        .flat_map(|concept| {
            concept
                .variants
                .iter()
                .map(|variant| variant.to_lowercase())
        })
        .collect::<Vec<_>>();
    let mut best_path = skill_paths[0].clone();
    let mut best_score = -1.0_f64;
    for path in skill_paths {
        let dir = suffix_stripped(path);
        let lower = dir.to_lowercase();
        let mut score = if dir.is_empty() { 0.2 } else { 0.1 };
        for variant in &variants {
            if variant.chars().count() >= 2 && lower.contains(variant) {
                score += 1.0;
            }
        }
        if score > best_score {
            best_score = score;
            best_path = path.clone();
        }
    }
    let subdir = suffix_stripped(&best_path).trim_matches('/').to_string();
    (!subdir.is_empty()).then_some(subdir)
}

fn infer_install(
    candidate: &RawCandidate,
    kind: &str,
    skill_subdir: Option<&str>,
) -> (String, String) {
    match kind {
        "skill" => (
            "skill".to_string(),
            match skill_subdir {
                Some(subdir) => format!("{}/{subdir}", candidate.full_name),
                None => candidate.full_name.clone(),
            },
        ),
        "mcp" => ("mcp-npx".to_string(), candidate.full_name.clone()),
        "plugin" => ("plugin".to_string(), candidate.full_name.clone()),
        _ => ("repo".to_string(), candidate.full_name.clone()),
    }
}

pub fn rank_candidates(candidates: &[RawCandidate], plan: &Plan, limit: usize) -> Vec<Hit> {
    let target_kind = &plan.inferred_kind;
    let max_rrf = candidates
        .iter()
        .map(|candidate| {
            candidate
                .lane_hits
                .iter()
                .map(|hit| hit.weight / (RRF_K + hit.rank as f64 + 1.0))
                .sum::<f64>()
        })
        .fold(0.05_f64, f64::max);

    let mut scored: Vec<(f64, Hit)> = Vec::new();
    for candidate in candidates {
        let rrf_raw = candidate
            .lane_hits
            .iter()
            .map(|hit| hit.weight / (RRF_K + hit.rank as f64 + 1.0))
            .sum::<f64>();
        let rrf_norm = clamp(rrf_raw / max_rrf, 0.0, 1.0);
        let field = field_fuzzy_score(candidate, &plan.concepts);
        let classified = classify(candidate);
        let kind = classified.kind.clone();
        let secondary = classified.secondary_kinds.clone();
        let signals = classified.signals.clone();

        let distinct_lanes = candidate
            .lane_hits
            .iter()
            .map(|hit| hit.lane_id.as_str())
            .collect::<HashSet<_>>()
            .len();
        let multi_lane_bonus = if distinct_lanes >= 3 {
            0.14
        } else if distinct_lanes == 2 {
            0.08
        } else {
            0.0
        };
        let mut category_delta = 0.0;
        if target_kind != "all" {
            if target_kind == "project" {
                if kind == "project" {
                    category_delta = 0.08;
                }
            } else {
                let target_confidence = classified
                    .confidence
                    .get(target_kind)
                    .copied()
                    .unwrap_or(0.0);
                if kind == *target_kind {
                    category_delta = 0.28 + (target_confidence * 0.1).min(0.14);
                } else if secondary.contains(target_kind) {
                    category_delta = 0.16;
                } else if target_confidence >= 0.3 {
                    category_delta = 0.04;
                } else {
                    category_delta = -0.34;
                }
            }
        }
        let star_norm = clamp((candidate.stars as f64 + 1.0).log10() / 4.5, 0.0, 1.0);
        let relevance_gate = clamp((field.score - 0.16) / 0.52, 0.06, 1.0);
        let category_gate = if category_delta < -0.1 { 0.25 } else { 1.0 };
        let star_bonus = star_norm * 0.24 * relevance_gate * category_gate;

        let mut quality_delta = recency_bonus(&candidate.updated_at);
        if candidate.archived {
            quality_delta -= 0.35;
        }
        if candidate.stars == 0 && !signals.has_skill_md {
            quality_delta -= 0.14;
        } else if candidate.stars < 3 && !signals.has_skill_md {
            quality_delta -= 0.06;
        }
        if candidate.description.trim().is_empty() {
            quality_delta -= 0.08;
        }
        if signals.official_org && field.score >= 0.4 {
            quality_delta += 0.12;
        }
        let haystack = format!(
            "{} {} {}",
            candidate.full_name,
            candidate.description,
            candidate.topics.join(" ")
        );
        if is_noise(&haystack) {
            quality_delta -= 0.52;
        }
        if is_awesome(candidate) && matches!(target_kind.as_str(), "skill" | "mcp" | "plugin") {
            quality_delta -= 0.2;
        }
        let direct_boost = plan
            .direct_repo
            .as_ref()
            .filter(|repo| repo.to_lowercase() == candidate.full_name.to_lowercase())
            .map(|_| 1.5)
            .unwrap_or(0.0);
        let name_match_bonus = if field.matched_name { 0.14 } else { 0.0 };
        let raw_score = field.score * 0.54
            + rrf_norm * 0.26
            + multi_lane_bonus
            + name_match_bonus
            + category_delta
            + star_bonus
            + quality_delta
            + direct_boost;

        let mut match_reasons = Vec::new();
        if direct_boost > 0.0 {
            match_reasons.push("精准仓库直达".to_string());
        }
        if field.matched_name {
            match_reasons.push("仓库名匹配".to_string());
        }
        if signals.has_skill_md {
            match_reasons.push("含 SKILL.md".to_string());
        }
        if kind == "mcp" && !signals.mcp_hints.is_empty() {
            match_reasons.push("MCP 标识".to_string());
        }
        if kind == "plugin" && !signals.plugin_hints.is_empty() {
            match_reasons.push("插件结构".to_string());
        }
        if signals.official_org {
            match_reasons.push("官方/核心组织".to_string());
        }
        if distinct_lanes >= 2 {
            match_reasons.push(format!("{distinct_lanes} 路命中"));
        }
        if field.matched_topic && match_reasons.len() < 4 {
            match_reasons.push("Topic 命中".to_string());
        }
        if field.matched_desc && match_reasons.len() < 3 {
            match_reasons.push("描述匹配".to_string());
        }
        let skill_subdir = if kind == "skill" {
            derive_skill_subdir(&signals.skill_paths, &plan.concepts)
        } else {
            None
        };
        let (install_kind, install_ref) = infer_install(candidate, &kind, skill_subdir.as_deref());
        let hit = Hit {
            full_name: candidate.full_name.clone(),
            owner: candidate.owner.clone(),
            repo: candidate.repo.clone(),
            url: candidate.url.clone(),
            description: candidate.description.clone(),
            kind,
            secondary_kinds: secondary,
            score: (clamp((raw_score + 0.2) / 1.35, 0.01, 1.0) * 100.0).round() as i64,
            stars: candidate.stars,
            forks: candidate.forks,
            language: candidate.language.clone(),
            license: candidate.license.clone(),
            updated_at: candidate.updated_at.clone(),
            default_branch: candidate.default_branch.clone(),
            match_reasons: match_reasons.into_iter().take(4).collect(),
            signals,
            install_ref,
            install_kind,
            install_command: None,
            skill_subdir,
        };
        scored.push((raw_score, hit));
    }
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.stars.cmp(&a.1.stars))
    });
    let top_raw = scored.first().map(|(score, _)| *score).unwrap_or(1.0);
    scored
        .into_iter()
        .take(limit)
        .map(|(raw_score, mut hit)| {
            if top_raw > 0.2 {
                hit.score = (clamp(raw_score / top_raw.max(0.95) * 98.0, 5.0, 99.0)).round() as i64;
            }
            hit
        })
        .collect()
}
