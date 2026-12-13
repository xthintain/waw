//! Wire tool preparation shared by both adapters.
//!
//! Ports three pure TS modules:
//! - `strict-schema.ts` (OpenAI structured-output normalization),
//! - `tool-choice.ts` (`required` inference, OpenAI/Anthropic tool bodies),
//! - `wire/tool-name.ts` (canonical ↔ wire-safe name map).
//!
//! Everything here is deterministic and side-effect free so the request bodies
//! can be compared against the TS implementation without a provider.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};
use waw_contracts::llm::{LlmMessage, LlmUserContent, LlmUserContentPart};

use crate::types::{OpenAiTool, ToolChoice};

// ---------------------------------------------------------------------------
// strict schema
// ---------------------------------------------------------------------------

const STRIP_KEYS: &[&str] = &[
    "$schema",
    "$id",
    "$comment",
    "examples",
    "default",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "uniqueItems",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "pattern",
    "patternProperties",
    "unevaluatedProperties",
    "minProperties",
    "maxProperties",
    "dependentRequired",
    "dependentSchemas",
    "if",
    "then",
    "else",
    "not",
];

fn json_scalar_any_of() -> Value {
    json!([
        {"type": "string"},
        {"type": "number"},
        {"type": "boolean"},
        {"type": "null"}
    ])
}

/// `ensureStrictJsonSchema`: required contains every key, objects are closed,
/// optional properties become nullable, unsupported keywords are stripped.
pub fn ensure_strict_json_schema(schema: &Value) -> Value {
    let mut node = schema.clone();
    normalize_node(&mut node);
    node
}

fn normalize_node(node: &mut Value) {
    let Value::Object(map) = node else {
        return;
    };
    if map.get("$ref").is_some_and(Value::is_string) {
        return;
    }
    strip_unsupported(map);

    if map.contains_key("oneOf") && !map.contains_key("anyOf") {
        if let Some(one_of) = map.remove("oneOf") {
            map.insert("anyOf".to_string(), one_of);
        }
    }

    for key in ["anyOf", "allOf"] {
        if let Some(Value::Array(list)) = map.get_mut(key) {
            for item in list.iter_mut() {
                normalize_node(item);
            }
        }
    }

    for defs_key in ["$defs", "definitions"] {
        if let Some(Value::Object(defs)) = map.get_mut(defs_key) {
            for value in defs.values_mut() {
                normalize_node(value);
            }
        }
    }

    infer_missing_type(map);
    let types = schema_types(map);
    let is_object = types.iter().any(|t| t == "object") || map.contains_key("properties");
    if is_object {
        normalize_object(map);
    }
    let types = schema_types(map);
    if types.iter().any(|t| t == "array")
        || map.get("items").is_some_and(|v| !v.is_null())
        || map.get("prefixItems").is_some_and(|v| !v.is_null())
    {
        normalize_array(map);
    }
}

fn strip_unsupported(map: &mut Map<String, Value>) {
    for key in STRIP_KEYS {
        map.remove(*key);
    }
}

fn infer_missing_type(map: &mut Map<String, Value>) {
    if !schema_types(map).is_empty() {
        return;
    }
    if map.get("anyOf").is_some_and(|v| v.is_array())
        || map.get("allOf").is_some_and(|v| v.is_array())
        || map.get("$ref").is_some_and(Value::is_string)
    {
        return;
    }
    let has_properties = map.get("properties").is_some_and(|v| !v.is_null());
    if has_properties || map.contains_key("additionalProperties") {
        map.insert("type".to_string(), json!("object"));
        return;
    }
    if map.get("items").is_some_and(|v| !v.is_null())
        || map.get("prefixItems").is_some_and(|v| !v.is_null())
    {
        map.insert("type".to_string(), json!("array"));
        return;
    }

    let description = map.get("description").cloned();
    map.clear();
    if let Some(description) = description {
        map.insert("description".to_string(), description);
    }
    map.insert("anyOf".to_string(), json_scalar_any_of());
}

fn normalize_object(map: &mut Map<String, Value>) {
    if map.get("type").is_none()
        || map.get("type") == Some(&Value::Null)
        || schema_types(map).is_empty()
    {
        map.insert("type".to_string(), json!("object"));
    }
    map.insert("additionalProperties".to_string(), json!(false));

    let mut props = match map.remove("properties") {
        Some(Value::Object(props)) => props,
        _ => Map::new(),
    };
    let required: HashSet<String> = match map.get("required") {
        Some(Value::Array(list)) => list
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        _ => HashSet::new(),
    };
    let keys: Vec<String> = props.keys().cloned().collect();
    map.insert(
        "required".to_string(),
        Value::Array(keys.iter().map(|key| json!(key)).collect()),
    );

    for key in keys {
        let normalized = match props.get(&key) {
            Some(Value::Object(_)) => {
                let mut child = props.get(&key).cloned().unwrap_or(Value::Null);
                normalize_node(&mut child);
                child
            }
            _ => {
                let mut fallback = json!({"type": "string"});
                normalize_node(&mut fallback);
                fallback
            }
        };
        let value = if required.contains(&key) {
            normalized
        } else {
            make_nullable(normalized)
        };
        props.insert(key, value);
    }
    map.insert("properties".to_string(), Value::Object(props));
}

fn normalize_array(map: &mut Map<String, Value>) {
    if let Some(Value::Array(prefix)) = map.get_mut("prefixItems") {
        for item in prefix.iter_mut() {
            normalize_node(item);
        }
    }
    let items = map.remove("items");
    let replacement = match items {
        Some(Value::Array(items)) => {
            let mut normalized = Vec::with_capacity(items.len());
            for mut item in items {
                if item.is_object() {
                    normalize_node(&mut item);
                    normalized.push(item);
                } else {
                    normalized.push(json!({"type": "string"}));
                }
            }
            json!({"anyOf": normalized})
        }
        Some(Value::Object(item)) => {
            let mut value = Value::Object(item);
            normalize_node(&mut value);
            value
        }
        Some(Value::Null) | None => json!({"type": "string"}),
        Some(other) => other,
    };
    map.insert("items".to_string(), replacement);
}

fn schema_types(map: &Map<String, Value>) -> Vec<String> {
    match map.get("type") {
        Some(Value::Array(list)) => list
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        Some(Value::String(text)) => vec![text.clone()],
        _ => Vec::new(),
    }
}

fn is_already_nullable(schema: &Value) -> bool {
    let Value::Object(map) = schema else {
        return false;
    };
    if schema_types(map).iter().any(|t| t == "null") {
        return true;
    }
    map.get("anyOf")
        .and_then(Value::as_array)
        .is_some_and(|list| {
            list.iter().any(|item| {
                item.get("type")
                    .and_then(Value::as_str)
                    .is_some_and(|t| t == "null")
            })
        })
}

fn make_nullable(schema: Value) -> Value {
    if is_already_nullable(&schema) {
        return schema;
    }
    let Value::Object(mut map) = schema else {
        return json!({"anyOf": [schema, {"type": "null"}]});
    };
    let types = schema_types(&map);
    if !types.is_empty() {
        let mut widened: Vec<Value> = types.into_iter().map(Value::String).collect();
        widened.push(json!("null"));
        map.insert("type".to_string(), Value::Array(widened));
        return Value::Object(map);
    }
    if let Some(Value::Array(any_of)) = map.remove("anyOf") {
        let mut widened = any_of;
        widened.push(json!({"type": "null"}));
        map.insert("anyOf".to_string(), Value::Array(widened));
        return Value::Object(map);
    }
    json!({"anyOf": [Value::Object(map), {"type": "null"}]})
}

// ---------------------------------------------------------------------------
// wire tool names
// ---------------------------------------------------------------------------

/// OpenAI Responses / Anthropic function-name pattern.
pub const WIRE_TOOL_NAME_PATTERN: &str = "^[a-zA-Z0-9_-]+$";

pub fn is_wire_safe_tool_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Runs of illegal characters become one `-`; leading/trailing `-` trimmed.
pub fn sanitize_wire_tool_name(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    let mut pending_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            if pending_dash && !out.is_empty() && ch != '-' {
                out.push('-');
            }
            pending_dash = false;
            out.push(ch);
        } else {
            pending_dash = true;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "tool".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Separator-insensitive form used to re-resolve a name the model rewrote.
pub fn loose_tool_name(name: &str) -> String {
    let lowered = name.to_lowercase();
    let mut out = String::with_capacity(lowered.len());
    let mut dash = false;
    for ch in lowered.chars() {
        if ch.is_ascii_alphanumeric() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            dash = false;
            out.push(ch);
        } else {
            dash = true;
        }
    }
    out
}

/// Canonical ↔ wire name map for one request.
#[derive(Debug, Default)]
pub struct WireToolNameMap {
    to_wire: HashMap<String, String>,
    to_canonical: HashMap<String, String>,
    loose: HashMap<String, String>,
    loose_ambiguous: HashSet<String>,
    used: HashSet<String>,
}

impl WireToolNameMap {
    pub fn new<I, S>(canonical_names: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let mut map = Self::default();
        let mut pending = Vec::new();
        for name in canonical_names {
            let name = name.into();
            if name.is_empty() || map.to_wire.contains_key(&name) {
                continue;
            }
            if is_wire_safe_tool_name(&name) {
                map.claim(&name, name.clone());
            } else {
                pending.push(name);
            }
        }
        for name in pending {
            let preferred = sanitize_wire_tool_name(&name);
            map.claim(&name, preferred);
        }
        map
    }

    fn claim(&mut self, canonical: &str, preferred: String) {
        let mut wire = preferred.clone();
        if self.used.contains(&wire)
            && self.to_canonical.get(&wire).map(String::as_str) != Some(canonical)
        {
            let mut index = 2;
            while self.used.contains(&format!("{preferred}_{index}")) {
                index += 1;
            }
            wire = format!("{preferred}_{index}");
        }
        self.used.insert(wire.clone());
        self.to_wire.insert(canonical.to_string(), wire.clone());
        self.to_canonical
            .insert(wire.clone(), canonical.to_string());
        let key = loose_tool_name(canonical);
        match self.loose.get(&key) {
            Some(previous) if previous != canonical => {
                self.loose_ambiguous.insert(key);
            }
            _ => {
                self.loose.insert(key, canonical.to_string());
            }
        }
    }

    pub fn encode(&mut self, canonical: &str) -> String {
        if let Some(wire) = self.to_wire.get(canonical) {
            return wire.clone();
        }
        let preferred = if is_wire_safe_tool_name(canonical) {
            canonical.to_string()
        } else {
            sanitize_wire_tool_name(canonical)
        };
        self.claim(canonical, preferred);
        self.to_wire
            .get(canonical)
            .cloned()
            .unwrap_or_else(|| canonical.to_string())
    }

    pub fn decode(&self, wire: &str) -> String {
        if let Some(canonical) = self.to_canonical.get(wire) {
            return canonical.clone();
        }
        let key = loose_tool_name(wire);
        if self.loose_ambiguous.contains(&key) {
            return wire.to_string();
        }
        self.loose
            .get(&key)
            .cloned()
            .unwrap_or_else(|| wire.to_string())
    }
}

/// Canonical names this request may see: advertised tools plus assistant
/// `tool_calls` already in the history.
pub fn collect_canonical_tool_names(tools: &[OpenAiTool], messages: &[LlmMessage]) -> Vec<String> {
    let mut names = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |name: &str| {
        if name.is_empty() || !seen.insert(name.to_string()) {
            return;
        }
        names.push(name.to_string());
    };
    for tool in tools {
        add(&tool.name);
    }
    for message in messages {
        if let LlmMessage::Assistant {
            tool_calls: Some(calls),
            ..
        } = message
        {
            for call in calls {
                add(&call.function.name);
            }
        }
    }
    names
}

pub fn wire_tool_name_map_from_context(
    tools: &[OpenAiTool],
    messages: &[LlmMessage],
) -> WireToolNameMap {
    WireToolNameMap::new(collect_canonical_tool_names(tools, messages))
}

// ---------------------------------------------------------------------------
// tool bodies
// ---------------------------------------------------------------------------

/// OpenAI Chat `tools[]` with strict-schema normalization.
pub fn prepare_openai_tools(tools: &[OpenAiTool], strict: bool) -> Vec<Value> {
    tools
        .iter()
        .map(|tool| {
            let parameters = if strict {
                ensure_strict_json_schema(&valid_parameters(&tool.parameters))
            } else {
                valid_parameters(&tool.parameters)
            };
            let mut function = Map::new();
            function.insert("name".to_string(), json!(tool.name));
            if let Some(description) = &tool.description {
                function.insert("description".to_string(), json!(description));
            }
            if strict {
                function.insert("strict".to_string(), json!(true));
            }
            function.insert("parameters".to_string(), parameters);
            json!({"type": "function", "function": Value::Object(function)})
        })
        .collect()
}

pub fn prepare_strict_openai_tools(tools: &[OpenAiTool]) -> Vec<Value> {
    prepare_openai_tools(tools, true)
}

/// Strict-normalized parameters with the same empty-object fallback the TS
/// adapter applied to `parameters ?? {type:'object',properties:{}}`.
pub fn strict_tool_parameters(parameters: &Value) -> Value {
    ensure_strict_json_schema(&valid_parameters(parameters))
}

fn valid_parameters(parameters: &Value) -> Value {
    if parameters.is_object() {
        parameters.clone()
    } else {
        json!({"type": "object", "properties": {}})
    }
}

/// `required` only when the user's final turn looks like an execution request.
pub fn infer_tool_choice(messages: &[LlmMessage], tools: &[OpenAiTool]) -> ToolChoice {
    if tools.is_empty() {
        return ToolChoice::Auto;
    }
    let Some(last) = messages.last() else {
        return ToolChoice::Auto;
    };
    match last {
        LlmMessage::Tool { .. } => ToolChoice::Auto,
        LlmMessage::User { content } => {
            if looks_like_execution_turn(&llm_user_text(content)) {
                ToolChoice::Required
            } else {
                ToolChoice::Auto
            }
        }
        LlmMessage::Assistant { .. } => ToolChoice::Auto,
    }
}

pub fn llm_user_text(content: &LlmUserContent) -> String {
    match content {
        LlmUserContent::Text(text) => text.clone(),
        LlmUserContent::Parts(parts) => parts
            .iter()
            .filter_map(|part| match part {
                LlmUserContentPart::Text { text } => Some(text.as_str()),
                LlmUserContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

/// Port of `looksLikeExecutionTurn`. Compiled once; the patterns are verbatim
/// from the TS source except for the `(?i)` prefix (TS used `/i`).
pub fn looks_like_execution_turn(text: &str) -> bool {
    let text = text.trim();
    if text.is_empty() {
        return false;
    }
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            r"(?i)^/(plan|goal|loop|workflow)\b",
            r"(?i)```(?:bash|sh|shell|zsh)\b",
            r"(?i)\b(?:shell_exec|run_command|npm |pnpm |yarn |bun |git |docker |kubectl |curl |wget |make |pytest |cargo |systemctl|journalctl)\b",
            r"(?:执行|运行|跑一下|跑下|帮我跑).{0,16}(?:命令|脚本|测试|构建|安装|任务)?",
            r"(?:在终端|用\s*shell|用终端|终端里)",
            r"(?:读一下|读取|打开|写入|创建|删除|修改).{0,12}(?:文件|目录|配置)",
            r"(?:安装依赖|重新构建|重启服务|查看日志|部署到|部署一下)",
            r"(?i)\b(?:run|execute|install|deploy|restart)\b.{0,48}\b(?:test|build|command|script|server|service|deps?)?\b",
        ]
        .iter()
        .map(|pattern| Regex::new(pattern).expect("static tool-choice regex"))
        .collect()
    });
    patterns.iter().any(|pattern| pattern.is_match(text))
}

/// Anthropic `tool_choice`: required → any, none → none, auto → auto.
pub fn to_anthropic_tool_choice(choice: ToolChoice) -> Value {
    match choice {
        ToolChoice::Required => json!({"type": "any"}),
        ToolChoice::None => json!({"type": "none"}),
        ToolChoice::Auto => json!({"type": "auto"}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_schema_closes_objects_and_nullable_optionals() {
        let schema = json!({
            "type": "object",
            "properties": {
                "command": {"type": "string", "minLength": 1},
                "timeout": {"type": "number"}
            },
            "required": ["command"]
        });
        let strict = ensure_strict_json_schema(&schema);
        assert_eq!(strict["additionalProperties"], json!(false));
        assert_eq!(strict["required"], json!(["command", "timeout"]));
        assert_eq!(strict["properties"]["command"]["type"], json!("string"));
        assert_eq!(
            strict["properties"]["timeout"]["type"],
            json!(["number", "null"])
        );
        assert!(strict["properties"]["command"].get("minLength").is_none());
    }

    #[test]
    fn strict_schema_infers_types_and_wraps_scalar_any() {
        let object = ensure_strict_json_schema(&json!({"properties": {"a": {"type": "string"}}}));
        assert_eq!(object["type"], json!("object"));
        let scalar = ensure_strict_json_schema(&json!({"description": "anything"}));
        assert_eq!(scalar["description"], json!("anything"));
        assert_eq!(scalar["anyOf"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn wire_names_round_trip_and_collide_safely() {
        let mut map = WireToolNameMap::new(["shell::exec", "web-search", "web::search"]);
        assert_eq!(map.encode("shell::exec"), "shell-exec");
        assert_eq!(map.encode("web-search"), "web-search");
        let aliased = map.encode("web::search");
        assert_eq!(aliased, "web-search_2");
        assert_eq!(map.decode(&aliased), "web::search");
        assert_eq!(map.decode("web-search"), "web-search");
        assert_eq!(map.decode("shell_exec"), "shell::exec");
    }

    #[test]
    fn ambiguous_loose_names_are_not_guessed() {
        let map = WireToolNameMap::new(["web::search", "web-search"]);
        assert_eq!(map.decode("web_search"), "web_search");
        assert_eq!(map.decode("web-search"), "web-search");
    }

    #[test]
    fn execution_turn_inference_matches_ts_cases() {
        assert!(!looks_like_execution_turn("你好"));
        assert!(looks_like_execution_turn("帮我跑一下 npm test"));
        assert!(looks_like_execution_turn("在终端执行 ls"));
        assert!(looks_like_execution_turn("```bash\nnpm install\n```"));
        assert!(looks_like_execution_turn("/plan 搭骨架"));
    }

    #[test]
    fn tool_choice_uses_last_message() {
        let tools = vec![OpenAiTool::new("echo", json!({"type": "object"}))];
        assert_eq!(
            infer_tool_choice(
                &[LlmMessage::User {
                    content: LlmUserContent::Text("你好".into())
                }],
                &tools
            ),
            ToolChoice::Auto
        );
        assert_eq!(
            infer_tool_choice(
                &[LlmMessage::User {
                    content: LlmUserContent::Text("帮我执行 npm test".into())
                }],
                &tools
            ),
            ToolChoice::Required
        );
    }

    #[test]
    fn prepared_tools_keep_ts_shape() {
        let tool = OpenAiTool::new(
            "echo",
            json!({"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"]}),
        );
        let prepared = prepare_openai_tools(&[tool], false);
        assert_eq!(prepared[0]["type"], json!("function"));
        assert_eq!(prepared[0]["function"]["name"], json!("echo"));
        assert!(prepared[0]["function"].get("strict").is_none());
    }

    #[test]
    fn anthropic_tool_choice_mapping() {
        assert_eq!(
            to_anthropic_tool_choice(ToolChoice::Required),
            json!({"type": "any"})
        );
        assert_eq!(
            to_anthropic_tool_choice(ToolChoice::None),
            json!({"type": "none"})
        );
        assert_eq!(
            to_anthropic_tool_choice(ToolChoice::Auto),
            json!({"type": "auto"})
        );
    }
}
