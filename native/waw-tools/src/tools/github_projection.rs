//! Model-facing projection for `github::search`. Kept separate from the client so
//! argument defaults and field truncation stay independent of the HTTP engine.

use serde_json::{json, Map, Value};

use super::github_rank::Hit;
use super::github_search::SearchResult;

pub(crate) fn search_limit(value: Option<&Value>) -> usize {
    let raw = match value {
        None => 8.0,
        Some(value) => super::result::js_number(Some(value)),
    };
    let raw = if raw == 0.0 || raw.is_nan() { 8.0 } else { raw };
    raw.max(1.0).min(20.0) as usize
}

fn hit_json(hit: &Hit) -> Value {
    let mut object = Map::new();
    object.insert("fullName".into(), json!(hit.full_name));
    object.insert("kind".into(), json!(hit.kind));
    if !hit.secondary_kinds.is_empty() {
        object.insert("secondaryKinds".into(), json!(hit.secondary_kinds));
    }
    object.insert("score".into(), json!(hit.score));
    object.insert("stars".into(), json!(hit.stars));
    if !hit.language.is_empty() {
        object.insert("language".into(), json!(hit.language));
    }
    if !hit.updated_at.is_empty() {
        object.insert("updatedAt".into(), json!(slice_utf16(&hit.updated_at, 10)));
    }
    object.insert(
        "description".into(),
        json!(slice_utf16(&hit.description, 220)),
    );
    object.insert("matchReasons".into(), json!(hit.match_reasons));
    object.insert("installKind".into(), json!(hit.install_kind));
    object.insert("installRef".into(), json!(hit.install_ref));
    if let Some(subdir) = &hit.skill_subdir {
        object.insert("skillSubdir".into(), json!(subdir));
    }
    if !hit.signals.skill_paths.is_empty() {
        object.insert("skillPaths".into(), json!(hit.signals.skill_paths));
    }
    object.insert("url".into(), json!(hit.url));
    Value::Object(object)
}

fn slice_utf16(value: &str, max: usize) -> String {
    if value.encode_utf16().count() <= max {
        return value.to_string();
    }
    let mut units = 0;
    let mut end = 0;
    for (index, ch) in value.char_indices() {
        let width = ch.len_utf16();
        if units + width > max {
            end = index;
            break;
        }
        units += width;
        end = index + ch.len_utf8();
    }
    value[..end].to_string()
}

pub(crate) fn search_json(result: &SearchResult) -> Value {
    let mut object = Map::new();
    object.insert("query".into(), json!(result.query));
    object.insert("kind".into(), json!(result.kind));
    object.insert("authMode".into(), json!(result.auth_mode));
    object.insert("cached".into(), json!(result.cached));
    object.insert("elapsedMs".into(), json!(result.elapsed_ms));
    if !result.corrections.is_empty() {
        object.insert(
            "corrections".into(),
            json!(result
                .corrections
                .iter()
                .map(|(from, to)| json!({"from": from, "to": to}))
                .collect::<Vec<_>>()),
        );
    }
    if !result.translations.is_empty() {
        object.insert(
            "translations".into(),
            json!(result
                .translations
                .iter()
                .map(|(from, to)| json!({"from": from, "to": to}))
                .collect::<Vec<_>>()),
        );
    }
    object.insert(
        "lanes".into(),
        json!(result
            .lanes_run
            .iter()
            .map(|lane| {
                let mut value = Map::new();
                value.insert("id".into(), json!(lane.id));
                value.insert("api".into(), json!(lane.api));
                value.insert("q".into(), json!(lane.q));
                value.insert("count".into(), json!(lane.count));
                if let Some(error) = &lane.error {
                    value.insert("error".into(), json!(error));
                }
                Value::Object(value)
            })
            .collect::<Vec<_>>()),
    );
    object.insert("rateLimited".into(), json!(result.rate_limited));
    if let Some(rate) = &result.rate_limit {
        object.insert(
            "rateLimit".into(),
            json!({
                "limit": rate.limit,
                "remaining": rate.remaining,
                "resetAt": rate.reset_at,
            }),
        );
    }
    if !result.warnings.is_empty() {
        object.insert("warnings".into(), json!(result.warnings));
    }
    object.insert(
        "hits".into(),
        json!(result.hits.iter().map(hit_json).collect::<Vec<_>>()),
    );
    Value::Object(object)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slices_by_utf16_code_units() {
        assert_eq!(slice_utf16("abcdef", 3), "abc");
        assert_eq!(slice_utf16("a😀b", 3), "a😀");
        assert_eq!(slice_utf16("abc", 9), "abc");
    }
}
