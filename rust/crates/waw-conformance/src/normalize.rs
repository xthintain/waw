//! Finite, versioned normalization for generated values.
//!
//! SPEC.md A1 allows exactly one class of difference between two auth runs:
//! values the server generates per request — request ids / per-request UUIDs
//! and freshly issued tokens. Everything else (status, service, email, user id,
//! field presence, error text) must match literally.
//!
//! `waw-conformance-normalization/1` therefore accepts only explicit JSON
//! pointers and header names whose **terminal key** is on a frozen list:
//!
//! | kind         | JSON terminal keys                                  | headers                                   |
//! | ------------ | --------------------------------------------------- | ----------------------------------------- |
//! | `request-id` | `requestId`                                         | `x-request-id`, `request-id`              |
//! | `uuid`       | `requestId`, `uuid`                                 | `x-request-id`                            |
//! | `token`      | `accessToken`, `refreshToken`, `token`, `idToken`   | *(not allowed in v1)*                     |
//!
//! Anything else is rejected when the suite loads, so a typo cannot silently
//! widen the allow-list. Distinct generated values map to numbered
//! placeholders (`<token:1>`, `<token:2>`, …) with one registry per side, which
//! preserves cross-event consistency: if the baseline reuses one requestId for
//! three events and the candidate emits three different ones, the placeholders
//! differ and the case fails.

use std::collections::HashMap;

use crate::json::JsonValue;

pub const NORMALIZATION_SCHEMA_V1: &str = "waw-conformance-normalization/1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RuleKind {
    RequestId,
    Uuid,
    Token,
}

impl RuleKind {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "request-id" => Some(Self::RequestId),
            "uuid" => Some(Self::Uuid),
            "token" => Some(Self::Token),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::RequestId => "request-id",
            Self::Uuid => "uuid",
            Self::Token => "token",
        }
    }

    fn placeholder_prefix(self) -> &'static str {
        match self {
            Self::RequestId => "request-id",
            Self::Uuid => "uuid",
            Self::Token => "token",
        }
    }

    fn allowed_json_keys(self) -> &'static [&'static str] {
        match self {
            Self::RequestId => &["requestId"],
            Self::Uuid => &["requestId", "uuid"],
            Self::Token => &["accessToken", "refreshToken", "token", "idToken"],
        }
    }

    fn allowed_headers(self) -> &'static [&'static str] {
        match self {
            Self::RequestId => &["x-request-id", "request-id"],
            Self::Uuid => &["x-request-id"],
            Self::Token => &[],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonRule {
    pub pointer: String,
    pub kind: RuleKind,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderRule {
    pub name: String,
    pub kind: RuleKind,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Normalization {
    pub json_rules: Vec<JsonRule>,
    pub header_rules: Vec<HeaderRule>,
}

impl Normalization {
    /// Parse and validate the `normalization` object of a suite.
    pub fn parse(value: &JsonValue) -> Result<Self, String> {
        let object = value
            .as_object()
            .ok_or_else(|| "normalization must be a JSON object".to_owned())?;
        reject_unknown_keys(
            object,
            &["schema", "jsonRules", "headerRules"],
            "normalization",
        )?;
        let schema = value
            .object_get("schema")
            .and_then(JsonValue::as_str)
            .ok_or_else(|| "normalization.schema must be a string".to_owned())?;
        if schema != NORMALIZATION_SCHEMA_V1 {
            return Err(format!(
                "normalization.schema must be {NORMALIZATION_SCHEMA_V1:?}, got {schema:?}"
            ));
        }

        let mut json_rules = Vec::new();
        if let Some(rules) = value.object_get("jsonRules") {
            let items = rules
                .as_array()
                .ok_or_else(|| "normalization.jsonRules must be an array".to_owned())?;
            for (index, item) in items.iter().enumerate() {
                let object = item
                    .as_object()
                    .ok_or_else(|| format!("normalization.jsonRules[{index}] must be an object"))?;
                reject_unknown_keys(object, &["pointer", "kind"], "jsonRules entry")?;
                let pointer = item
                    .object_get("pointer")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(|| format!("jsonRules[{index}].pointer must be a string"))?;
                let kind = item
                    .object_get("kind")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(|| format!("jsonRules[{index}].kind must be a string"))?;
                let kind = RuleKind::parse(kind)
                    .ok_or_else(|| format!("jsonRules[{index}].kind is not versioned: {kind}"))?;
                validate_json_pointer(pointer, kind)
                    .map_err(|message| format!("jsonRules[{index}]: {message}"))?;
                if json_rules
                    .iter()
                    .any(|rule: &JsonRule| rule.pointer == pointer)
                {
                    return Err(format!("duplicate normalization pointer: {pointer}"));
                }
                json_rules.push(JsonRule {
                    pointer: pointer.to_owned(),
                    kind,
                });
            }
        }

        let mut header_rules: Vec<HeaderRule> = Vec::new();
        if let Some(rules) = value.object_get("headerRules") {
            let items = rules
                .as_array()
                .ok_or_else(|| "normalization.headerRules must be an array".to_owned())?;
            for (index, item) in items.iter().enumerate() {
                let object = item.as_object().ok_or_else(|| {
                    format!("normalization.headerRules[{index}] must be an object")
                })?;
                reject_unknown_keys(object, &["name", "kind"], "headerRules entry")?;
                let name = item
                    .object_get("name")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(|| format!("headerRules[{index}].name must be a string"))?;
                let kind = item
                    .object_get("kind")
                    .and_then(JsonValue::as_str)
                    .ok_or_else(|| format!("headerRules[{index}].kind must be a string"))?;
                let kind = RuleKind::parse(kind)
                    .ok_or_else(|| format!("headerRules[{index}].kind is not versioned: {kind}"))?;
                let lower = name.to_ascii_lowercase();
                if !kind.allowed_headers().contains(&lower.as_str()) {
                    return Err(format!(
                        "headerRules[{index}]: {name:?} may not be normalized as {}",
                        kind.as_str()
                    ));
                }
                if header_rules.iter().any(|rule| rule.name == lower) {
                    return Err(format!("duplicate normalization header: {name}"));
                }
                header_rules.push(HeaderRule { name: lower, kind });
            }
        }

        Ok(Self {
            json_rules,
            header_rules,
        })
    }

    pub fn is_empty(&self) -> bool {
        self.json_rules.is_empty() && self.header_rules.is_empty()
    }

    /// Replace every allow-listed JSON value with its side-local placeholder.
    pub fn apply_json(
        &self,
        value: &mut JsonValue,
        registry: &mut PlaceholderRegistry,
    ) -> AppliedStats {
        let mut stats = AppliedStats::default();
        for rule in &self.json_rules {
            if let Some(slot) = value.pointer_mut(&rule.pointer) {
                if let JsonValue::String(raw) = slot {
                    let placeholder = registry.placeholder(rule.kind, raw);
                    *slot = JsonValue::String(placeholder);
                    stats.bump(rule.kind);
                }
            }
        }
        stats
    }

    /// Replace allow-listed header values (matched case-insensitively).
    pub fn apply_headers(
        &self,
        headers: &mut [(String, String)],
        registry: &mut PlaceholderRegistry,
    ) -> AppliedStats {
        let mut stats = AppliedStats::default();
        for rule in &self.header_rules {
            for (name, value) in headers.iter_mut() {
                if name.eq_ignore_ascii_case(&rule.name) {
                    let placeholder = registry.placeholder(rule.kind, value);
                    *value = placeholder;
                    stats.bump(rule.kind);
                }
            }
        }
        stats
    }

    /// Remove every allow-listed JSON leaf. Used before matching a fixture's
    /// expectation, which must not pin generated values.
    pub fn strip_ignored(&self, value: &mut JsonValue) {
        for rule in &self.json_rules {
            value.remove_at_pointer(&rule.pointer);
        }
    }

    /// True when a header is normalized, so an expectation cannot pin it.
    pub fn header_is_normalized(&self, name: &str) -> bool {
        self.header_rules
            .iter()
            .any(|rule| rule.name.eq_ignore_ascii_case(name))
    }

    /// Report-facing description (no values, only the finite rule list).
    pub fn describe(&self) -> JsonValue {
        let json_rules = self
            .json_rules
            .iter()
            .map(|rule| {
                crate::json_obj! {
                    "pointer" => rule.pointer.clone(),
                    "kind" => rule.kind.as_str(),
                }
            })
            .collect::<Vec<_>>();
        let header_rules = self
            .header_rules
            .iter()
            .map(|rule| {
                crate::json_obj! {
                    "name" => rule.name.clone(),
                    "kind" => rule.kind.as_str(),
                }
            })
            .collect::<Vec<_>>();
        crate::json_obj! {
            "schema" => NORMALIZATION_SCHEMA_V1,
            "jsonRules" => json_rules,
            "headerRules" => header_rules,
        }
    }
}

fn reject_unknown_keys(
    object: &[(String, JsonValue)],
    allowed: &[&str],
    context: &str,
) -> Result<(), String> {
    for (key, _) in object {
        if !allowed.contains(&key.as_str()) {
            return Err(format!("{context} has an unknown key: {key}"));
        }
    }
    Ok(())
}

fn validate_json_pointer(pointer: &str, kind: RuleKind) -> Result<(), String> {
    if !pointer.starts_with('/') {
        return Err(format!("pointer must start with '/': {pointer}"));
    }
    if pointer.contains('*') {
        return Err(format!("wildcards are not part of v1: {pointer}"));
    }
    let terminal = pointer
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .replace("~1", "/")
        .replace("~0", "~");
    if !kind.allowed_json_keys().contains(&terminal.as_str()) {
        return Err(format!(
            "pointer {pointer:?} ends in {terminal:?}, which may not be normalized as {}; \
             the versioned allow-list is requestId/uuid and accessToken/refreshToken/token/idToken",
            kind.as_str()
        ));
    }
    Ok(())
}

#[derive(Debug, Default, Clone)]
pub struct PlaceholderRegistry {
    assigned: HashMap<(RuleKind, String), String>,
    next: HashMap<RuleKind, u32>,
}

impl PlaceholderRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn placeholder(&mut self, kind: RuleKind, raw: &str) -> String {
        if let Some(existing) = self.assigned.get(&(kind, raw.to_owned())) {
            return existing.clone();
        }
        let next = self.next.entry(kind).or_insert(1);
        let placeholder = format!("<{}:{}>", kind.placeholder_prefix(), *next);
        *next += 1;
        self.assigned
            .insert((kind, raw.to_owned()), placeholder.clone());
        placeholder
    }

    pub fn unique_values(&self, kind: RuleKind) -> usize {
        self.assigned.keys().filter(|(key, _)| *key == kind).count()
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct AppliedStats {
    pub request_id: u32,
    pub uuid: u32,
    pub token: u32,
}

impl AppliedStats {
    fn bump(&mut self, kind: RuleKind) {
        match kind {
            RuleKind::RequestId => self.request_id += 1,
            RuleKind::Uuid => self.uuid += 1,
            RuleKind::Token => self.token += 1,
        }
    }

    pub fn total(&self) -> u32 {
        self.request_id + self.uuid + self.token
    }

    pub fn merge(&mut self, other: AppliedStats) {
        self.request_id += other.request_id;
        self.uuid += other.uuid;
        self.token += other.token;
    }

    pub fn describe(&self) -> JsonValue {
        crate::json_obj! {
            "requestId" => self.request_id as u64,
            "uuid" => self.uuid as u64,
            "token" => self.token as u64,
            "total" => self.total() as u64,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn normalization(json: &str) -> Normalization {
        Normalization::parse(&JsonValue::parse(json).unwrap()).unwrap()
    }

    #[test]
    fn accepts_only_the_frozen_allow_list() {
        let valid = r#"{
            "schema": "waw-conformance-normalization/1",
            "jsonRules": [
                {"pointer": "/requestId", "kind": "request-id"},
                {"pointer": "/accessToken", "kind": "token"},
                {"pointer": "/tokens/refreshToken", "kind": "token"}
            ],
            "headerRules": [{"name": "x-request-id", "kind": "request-id"}]
        }"#;
        let parsed = normalization(valid);
        assert_eq!(parsed.json_rules.len(), 3);
        assert_eq!(parsed.header_rules.len(), 1);

        for (pointer, kind) in [
            ("/service", "request-id"),
            ("/email", "token"),
            ("/userId", "token"),
            ("/nested/name", "uuid"),
            ("/*", "request-id"),
            ("requestId", "request-id"),
        ] {
            let invalid = format!(
                r#"{{"schema":"waw-conformance-normalization/1",
                    "jsonRules":[{{"pointer":"{pointer}","kind":"{kind}"}}]}}"#
            );
            assert!(
                Normalization::parse(&JsonValue::parse(&invalid).unwrap()).is_err(),
                "{pointer} as {kind} must be rejected"
            );
        }

        let bad_header = r#"{"schema":"waw-conformance-normalization/1",
            "headerRules":[{"name":"authorization","kind":"token"}]}"#;
        assert!(Normalization::parse(&JsonValue::parse(bad_header).unwrap()).is_err());
        let bad_schema = r#"{"schema":"waw-conformance-normalization/2"}"#;
        assert!(Normalization::parse(&JsonValue::parse(bad_schema).unwrap()).is_err());
        let unknown_key =
            r#"{"schema":"waw-conformance-normalization/1","allowList":["requestId"]}"#;
        assert!(Normalization::parse(&JsonValue::parse(unknown_key).unwrap()).is_err());
    }

    #[test]
    fn placeholders_preserve_identity_within_a_side() {
        let rules = normalization(
            r#"{"schema":"waw-conformance-normalization/1",
                "jsonRules":[{"pointer":"/requestId","kind":"request-id"},
                             {"pointer":"/accessToken","kind":"token"}]}"#,
        );
        let mut registry = PlaceholderRegistry::new();
        let mut first = JsonValue::parse(r#"{"requestId":"r-1","accessToken":"a"}"#).unwrap();
        let mut second = JsonValue::parse(r#"{"requestId":"r-1","accessToken":"b"}"#).unwrap();
        let stats1 = rules.apply_json(&mut first, &mut registry);
        let stats2 = rules.apply_json(&mut second, &mut registry);
        assert_eq!(stats1.total(), 2);
        assert_eq!(stats2.total(), 2);
        assert_eq!(
            first.object_get("requestId").and_then(JsonValue::as_str),
            Some("<request-id:1>")
        );
        assert_eq!(
            second.object_get("accessToken").and_then(JsonValue::as_str),
            Some("<token:2>")
        );
        assert_eq!(
            first.object_get("accessToken").and_then(JsonValue::as_str),
            Some("<token:1>")
        );
        assert_eq!(registry.unique_values(RuleKind::Token), 2);
    }

    #[test]
    fn only_string_leaves_are_replaced() {
        let rules = normalization(
            r#"{"schema":"waw-conformance-normalization/1",
                "jsonRules":[{"pointer":"/requestId","kind":"request-id"}]}"#,
        );
        let mut value = JsonValue::parse(r#"{"requestId":null}"#).unwrap();
        let stats = rules.apply_json(&mut value, &mut PlaceholderRegistry::new());
        assert_eq!(stats.total(), 0);
        assert!(value.object_get("requestId").unwrap().is_null());
    }

    #[test]
    fn strip_ignored_removes_generated_leaves_for_expectations() {
        let rules = normalization(
            r#"{"schema":"waw-conformance-normalization/1",
                "jsonRules":[{"pointer":"/requestId","kind":"request-id"},
                             {"pointer":"/accessToken","kind":"token"},
                             {"pointer":"/refreshToken","kind":"token"}]}"#,
        );
        let mut value = JsonValue::parse(
            r#"{"userId":"u1","email":"a@b","accessToken":"x","refreshToken":"y","requestId":"r"}"#,
        )
        .unwrap();
        rules.strip_ignored(&mut value);
        assert_eq!(
            value,
            JsonValue::parse(r#"{"userId":"u1","email":"a@b"}"#).unwrap()
        );
    }

    #[test]
    fn headers_apply_case_insensitively() {
        let rules = normalization(
            r#"{"schema":"waw-conformance-normalization/1",
                "headerRules":[{"name":"x-request-id","kind":"request-id"}]}"#,
        );
        let mut headers = vec![
            ("X-Request-Id".to_owned(), "abc".to_owned()),
            ("content-type".to_owned(), "application/json".to_owned()),
        ];
        let stats = rules.apply_headers(&mut headers, &mut PlaceholderRegistry::new());
        assert_eq!(stats.request_id, 1);
        assert_eq!(headers[0].1, "<request-id:1>");
        assert_eq!(headers[1].1, "application/json");
        assert!(rules.header_is_normalized("X-REQUEST-ID"));
        assert!(!rules.header_is_normalized("content-type"));
    }
}
