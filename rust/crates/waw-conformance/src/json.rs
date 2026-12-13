//! Minimal, dependency-free JSON value with stable object order.
//!
//! The conformance crate is intentionally dependency-free: adding `serde_json`
//! would rewrite `rust/Cargo.lock`, which T001 owns (TASKS.md "并行与文件冲突
//! 规则" 1). The subset here is complete JSON: strings with every escape
//! including surrogate pairs, numbers preserved textually, arrays, objects.
//!
//! Two properties matter for conformance work:
//!
//! - **Insertion order is preserved** so a report diff can point at the same
//!   key order the wire produced.
//! - **Equality is structural**: object key order is ignored, while array order
//!   is significant. This mirrors PLAN.md §2.2 rule 4 (`jsonb` key order is
//!   not part of the contract).

use std::fmt;

/// A parsed JSON value. Numbers keep their original literal so a report can
/// echo the wire text; comparison is numeric.
#[derive(Debug, Clone, Default)]
pub enum JsonValue {
    #[default]
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

impl PartialEq for JsonValue {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Null, Self::Null) => true,
            (Self::Bool(a), Self::Bool(b)) => a == b,
            (Self::Number(a), Self::Number(b)) => numbers_equal(a, b),
            (Self::String(a), Self::String(b)) => a == b,
            (Self::Array(a), Self::Array(b)) => a == b,
            (Self::Object(a), Self::Object(b)) => objects_equal(a, b),
            _ => false,
        }
    }
}

fn numbers_equal(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if let (Ok(x), Ok(y)) = (a.parse::<i64>(), b.parse::<i64>()) {
        return x == y;
    }
    match (a.parse::<f64>(), b.parse::<f64>()) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

fn objects_equal(a: &[(String, JsonValue)], b: &[(String, JsonValue)]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().all(|(key, value)| {
        b.iter()
            .find(|(other, _)| other == key)
            .is_some_and(|(_, other)| value == other)
    })
}

impl JsonValue {
    pub fn object(pairs: Vec<(String, JsonValue)>) -> Self {
        Self::Object(pairs)
    }

    pub fn string(value: impl Into<String>) -> Self {
        Self::String(value.into())
    }

    pub fn number(value: impl Into<String>) -> Self {
        Self::Number(value.into())
    }

    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Self::Number(raw) => raw.parse::<u64>().ok(),
            _ => None,
        }
    }

    pub fn as_usize(&self) -> Option<usize> {
        self.as_u64().and_then(|value| usize::try_from(value).ok())
    }

    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            Self::Array(items) => Some(items),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&[(String, JsonValue)]> {
        match self {
            Self::Object(entries) => Some(entries),
            _ => None,
        }
    }

    pub fn object_get(&self, key: &str) -> Option<&JsonValue> {
        self.as_object()?
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value)
    }

    pub fn object_get_mut(&mut self, key: &str) -> Option<&mut JsonValue> {
        match self {
            Self::Object(entries) => entries
                .iter_mut()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value),
            _ => None,
        }
    }

    /// Insert or replace an object member, keeping the first insertion order.
    pub fn object_insert(&mut self, key: &str, value: JsonValue) {
        if let Self::Object(entries) = self {
            if let Some((_, slot)) = entries.iter_mut().find(|(name, _)| name == key) {
                *slot = value;
            } else {
                entries.push((key.to_owned(), value));
            }
        }
    }

    pub fn object_remove(&mut self, key: &str) -> Option<JsonValue> {
        match self {
            Self::Object(entries) => {
                let index = entries.iter().position(|(name, _)| name == key)?;
                Some(entries.remove(index).1)
            }
            _ => None,
        }
    }

    /// Resolve an RFC 6901 JSON pointer (`""` means the whole value).
    pub fn pointer(&self, pointer: &str) -> Option<&JsonValue> {
        let mut current = self;
        for token in pointer_tokens(pointer)? {
            current = match current {
                Self::Object(entries) => entries
                    .iter()
                    .find(|(name, _)| name.as_str() == token.as_str())
                    .map(|(_, value)| value)?,
                Self::Array(items) => items.get(token.parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(current)
    }

    pub fn pointer_mut(&mut self, pointer: &str) -> Option<&mut JsonValue> {
        let tokens = pointer_tokens(pointer)?;
        let mut current = self;
        for token in tokens {
            current = match current {
                Self::Object(entries) => entries
                    .iter_mut()
                    .find(|(name, _)| name.as_str() == token.as_str())
                    .map(|(_, value)| value)?,
                Self::Array(items) => items.get_mut(token.parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(current)
    }

    /// Replace the value at `pointer` if (and only if) the path already exists.
    /// Returns whether a replacement happened. Used by normalization, which must
    /// never invent keys the server did not send.
    pub fn replace_at_pointer(&mut self, pointer: &str, value: JsonValue) -> bool {
        match self.pointer_mut(pointer) {
            Some(slot) => {
                *slot = value;
                true
            }
            None => false,
        }
    }

    /// Remove the value at `pointer`, returning it when present.
    pub fn remove_at_pointer(&mut self, pointer: &str) -> Option<JsonValue> {
        let tokens = pointer_tokens(pointer)?;
        let (last, parents) = tokens.split_last()?;
        let mut current = self;
        for token in parents {
            current = match current {
                Self::Object(entries) => entries
                    .iter_mut()
                    .find(|(name, _)| name.as_str() == token.as_str())
                    .map(|(_, value)| value)?,
                Self::Array(items) => items.get_mut(token.parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        match current {
            Self::Object(entries) => {
                let index = entries
                    .iter()
                    .position(|(name, _)| name.as_str() == last.as_str())?;
                Some(entries.remove(index).1)
            }
            Self::Array(items) => {
                let index = last.parse::<usize>().ok()?;
                if index >= items.len() {
                    return None;
                }
                Some(items.remove(index))
            }
            _ => None,
        }
    }

    pub fn parse(input: &str) -> Result<Self, JsonError> {
        crate::json_parse::parse(input)
    }

    pub fn to_compact(&self) -> String {
        let mut out = String::new();
        write_value(self, &mut out, None, 0);
        out
    }

    pub fn to_pretty(&self) -> String {
        let mut out = String::new();
        write_value(self, &mut out, Some(2), 0);
        out
    }
}

/// Conversion used by [`crate::json_obj`]. Handles primitives, strings,
/// `Option` (None → null), and arrays, so report builders stay readable.
pub trait IntoJson {
    fn into_json(self) -> JsonValue;
}

impl IntoJson for JsonValue {
    fn into_json(self) -> JsonValue {
        self
    }
}

impl IntoJson for &str {
    fn into_json(self) -> JsonValue {
        JsonValue::String(self.to_owned())
    }
}

impl IntoJson for String {
    fn into_json(self) -> JsonValue {
        JsonValue::String(self)
    }
}

impl IntoJson for &String {
    fn into_json(self) -> JsonValue {
        JsonValue::String(self.clone())
    }
}

impl IntoJson for bool {
    fn into_json(self) -> JsonValue {
        JsonValue::Bool(self)
    }
}

macro_rules! impl_into_json_integer {
    ($($kind:ty),* $(,)?) => {
        $(
            impl IntoJson for $kind {
                fn into_json(self) -> JsonValue {
                    JsonValue::Number(self.to_string())
                }
            }
        )*
    };
}

impl_into_json_integer!(u16, u32, u64, usize, i32, i64);

impl<T: IntoJson> IntoJson for Option<T> {
    fn into_json(self) -> JsonValue {
        match self {
            Some(value) => value.into_json(),
            None => JsonValue::Null,
        }
    }
}

impl<T: IntoJson> IntoJson for Vec<T> {
    fn into_json(self) -> JsonValue {
        JsonValue::Array(self.into_iter().map(IntoJson::into_json).collect())
    }
}

impl From<&str> for JsonValue {
    fn from(value: &str) -> Self {
        Self::String(value.to_owned())
    }
}

impl From<String> for JsonValue {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl From<bool> for JsonValue {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<u64> for JsonValue {
    fn from(value: u64) -> Self {
        Self::Number(value.to_string())
    }
}

impl From<usize> for JsonValue {
    fn from(value: usize) -> Self {
        Self::Number(value.to_string())
    }
}

impl From<i64> for JsonValue {
    fn from(value: i64) -> Self {
        Self::Number(value.to_string())
    }
}

impl From<Vec<JsonValue>> for JsonValue {
    fn from(value: Vec<JsonValue>) -> Self {
        Self::Array(value)
    }
}

impl From<Option<JsonValue>> for JsonValue {
    fn from(value: Option<JsonValue>) -> Self {
        value.unwrap_or(Self::Null)
    }
}

/// Build an object literal while keeping source order.
#[macro_export]
macro_rules! json_obj {
    ($($key:expr => $value:expr),* $(,)?) => {
        $crate::json::JsonValue::Object(vec![
            $(($key.to_string(), $crate::json::IntoJson::into_json($value))),*
        ])
    };
}

fn pointer_tokens(pointer: &str) -> Option<Vec<String>> {
    if pointer.is_empty() {
        return Some(Vec::new());
    }
    let rest = pointer.strip_prefix('/')?;
    Some(
        rest.split('/')
            .map(|token| token.replace("~1", "/").replace("~0", "~"))
            .collect(),
    )
}

fn write_value(value: &JsonValue, out: &mut String, indent: Option<usize>, depth: usize) {
    match value {
        JsonValue::Null => out.push_str("null"),
        JsonValue::Bool(true) => out.push_str("true"),
        JsonValue::Bool(false) => out.push_str("false"),
        JsonValue::Number(raw) => out.push_str(raw),
        JsonValue::String(text) => write_string(text, out),
        JsonValue::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(out, indent, depth + 1);
                write_value(item, out, indent, depth + 1);
            }
            newline(out, indent, depth);
            out.push(']');
        }
        JsonValue::Object(entries) => {
            if entries.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push('{');
            for (index, (key, item)) in entries.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                newline(out, indent, depth + 1);
                write_string(key, out);
                out.push(':');
                if indent.is_some() {
                    out.push(' ');
                }
                write_value(item, out, indent, depth + 1);
            }
            newline(out, indent, depth);
            out.push('}');
        }
    }
}

fn newline(out: &mut String, indent: Option<usize>, depth: usize) {
    if let Some(width) = indent {
        out.push('\n');
        for _ in 0..width * depth {
            out.push(' ');
        }
    }
}

fn write_string(text: &str, out: &mut String) {
    out.push('"');
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            ch if (ch as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", ch as u32));
            }
            ch => out.push(ch),
        }
    }
    out.push('"');
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonError {
    pub offset: usize,
    pub message: String,
}

impl fmt::Display for JsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "json error at byte {}: {}", self.offset, self.message)
    }
}

impl std::error::Error for JsonError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_every_value_kind() {
        let value = JsonValue::parse(r#"{"a":null,"b":true,"c":-1.5e2,"d":"x","e":[1,2],"f":{}}"#)
            .expect("valid json");
        assert_eq!(value.object_get("a"), Some(&JsonValue::Null));
        assert_eq!(value.object_get("b"), Some(&JsonValue::Bool(true)));
        assert_eq!(
            value.object_get("c"),
            Some(&JsonValue::Number("-1.5e2".to_owned()))
        );
        assert_eq!(value.object_get("d").and_then(JsonValue::as_str), Some("x"));
        assert_eq!(
            value
                .object_get("e")
                .and_then(JsonValue::as_array)
                .map(<[JsonValue]>::len),
            Some(2)
        );
        assert!(value.object_get("f").is_some());
    }

    #[test]
    fn round_trips_unicode_and_escapes() {
        let source = r#"{"text":"line\n\"quoted\" \u4f60\u597d \ud83d\ude00"}"#;
        let value = JsonValue::parse(source).expect("valid json");
        let text = value
            .object_get("text")
            .and_then(JsonValue::as_str)
            .unwrap();
        assert_eq!(text, "line\n\"quoted\" 你好 😀");
        let reparsed = JsonValue::parse(&value.to_compact()).expect("round trip");
        assert_eq!(value, reparsed);
        let pretty = value.to_pretty();
        assert_eq!(JsonValue::parse(&pretty).unwrap(), value);
    }

    #[test]
    fn object_equality_ignores_key_order_but_array_order_counts() {
        let a = JsonValue::parse(r#"{"a":1,"b":[1,2]}"#).unwrap();
        let b = JsonValue::parse(r#"{"b":[1,2],"a":1}"#).unwrap();
        assert_eq!(a, b);
        let c = JsonValue::parse(r#"{"a":1,"b":[2,1]}"#).unwrap();
        assert_ne!(a, c);
    }

    #[test]
    fn numbers_compare_numerically() {
        assert_eq!(
            JsonValue::Number("1".to_owned()),
            JsonValue::Number("1.0".to_owned())
        );
        assert_ne!(
            JsonValue::Number("1".to_owned()),
            JsonValue::Number("2".to_owned())
        );
    }

    #[test]
    fn pointer_replace_and_remove() {
        let mut value = JsonValue::parse(r#"{"a":{"b":1},"list":[{"x":1}]}"#).unwrap();
        assert!(value.replace_at_pointer("/a/b", JsonValue::Number("2".to_owned())));
        assert!(!value.replace_at_pointer("/a/missing", JsonValue::Null));
        assert_eq!(
            value.pointer("/a/b"),
            Some(&JsonValue::Number("2".to_owned()))
        );
        assert_eq!(
            value.remove_at_pointer("/list/0/x"),
            Some(JsonValue::Number("1".to_owned()))
        );
        assert!(value.pointer("/list/0/x").is_none());
        assert_eq!(value.pointer(""), Some(&value));
    }

    #[test]
    fn escapes_pointer_tokens() {
        let value = JsonValue::parse(r#"{"a/b":1,"c~d":2}"#).unwrap();
        assert_eq!(
            value.pointer("/a~1b"),
            Some(&JsonValue::Number("1".to_owned()))
        );
        assert_eq!(
            value.pointer("/c~0d"),
            Some(&JsonValue::Number("2".to_owned()))
        );
    }

    #[test]
    fn rejects_invalid_json() {
        for source in [
            "",
            "{",
            "[1,]",
            "{\"a\":}",
            "\"\\ud800\"",
            "01",
            "1 2",
            "{\"a\":1,}",
        ] {
            assert!(
                JsonValue::parse(source).is_err(),
                "should reject {source:?}"
            );
        }
    }

    #[test]
    fn duplicate_keys_keep_last_like_json_parse() {
        let value = JsonValue::parse(r#"{"a":1,"a":2}"#).unwrap();
        assert_eq!(
            value.object_get("a"),
            Some(&JsonValue::Number("2".to_owned()))
        );
        assert_eq!(value.as_object().unwrap().len(), 1);
    }

    #[test]
    fn depth_limit_is_enforced() {
        let deep = "[".repeat(200) + &"]".repeat(200);
        assert!(JsonValue::parse(&deep).is_err());
    }
}
