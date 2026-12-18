//! One tool result, exactly in the shape `CallToolResult` has on the wire.
//!
//! `isError` is camelCase and omitted when false, matching the TS
//! `jsonResult`/`textResult` helpers. Content is always a text block today; the
//! enum leaves room for the JSON block without changing the protocol.
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Content {
    Text { text: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolResult {
    pub content: Vec<Content>,
    #[serde(rename = "isError", skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
}

impl ToolResult {
    pub fn text(text: impl Into<String>) -> Self {
        Self {
            content: vec![Content::Text { text: text.into() }],
            is_error: Some(false),
        }
    }

    /// A bare text block with NO `isError` key.
    ///
    /// `misc::echo` deliberately returns this shape in TS (it predates the
    /// shared helper), and the wire result is part of the tool's contract.
    pub fn bare_text(text: impl Into<String>) -> Self {
        Self {
            content: vec![Content::Text { text: text.into() }],
            is_error: None,
        }
    }

    pub fn error(text: impl Into<String>) -> Self {
        Self {
            content: vec![Content::Text { text: text.into() }],
            is_error: Some(true),
        }
    }

    pub fn texts(blocks: Vec<String>, is_error: bool) -> Self {
        Self {
            content: blocks
                .into_iter()
                .map(|text| Content::Text { text })
                .collect(),
            is_error: Some(is_error),
        }
    }

    /// Pretty JSON, matching `JSON.stringify(value, null, 2)`.
    pub fn json(value: &Value) -> Self {
        match serde_json::to_string_pretty(value) {
            Ok(text) => Self::text(text),
            Err(err) => Self::error(format!("json encode failed: {err}")),
        }
    }

    pub fn json_error(value: &Value) -> Self {
        match serde_json::to_string_pretty(value) {
            Ok(text) => Self::error(text),
            Err(err) => Self::error(format!("json encode failed: {err}")),
        }
    }
}

/// `String(value)` for the common argument shapes.
///
/// The handlers use `String(args.x ?? '')`; that means null/missing become the
/// empty string, while numbers and booleans use JS spelling. Objects are the
/// one place JS would say `[object Object]`, which is preserved because a
/// provider that sent an object deserves the same error text as before.
pub fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_string(),
        Value::Bool(v) => v.to_string(),
        Value::Number(v) => number_to_string(v.as_f64().unwrap_or(f64::NAN)),
        Value::String(v) => v.clone(),
        Value::Array(items) => items.iter().map(js_string).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

pub fn arg_string(args: &Value, key: &str) -> String {
    match args.get(key) {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    }
}

/// `Number(value)` for calculator operands.
pub fn js_number(value: Option<&Value>) -> f64 {
    match value {
        // `Number(undefined)` is NaN; `Number(null)` is 0. The two must not be
        // collapsed: a provider that omits an operand should see NaN, exactly
        // like the TS `Number(args.a)` call did.
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(v)) => {
            if *v {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Number(v)) => v.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(v)) => {
            let text = v.trim();
            if text.is_empty() {
                0.0
            } else if text == "Infinity" || text == "+Infinity" {
                f64::INFINITY
            } else if text == "-Infinity" {
                f64::NEG_INFINITY
            } else {
                text.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Some(Value::Array(items)) => match items.len() {
            0 => 0.0,
            1 => js_number(items.first()),
            _ => f64::NAN,
        },
        Some(Value::Object(_)) => f64::NAN,
    }
}

/// JS `String(number)` for the values a calculator can produce.
pub fn number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_string();
    }
    if value == f64::INFINITY {
        return "Infinity".to_string();
    }
    if value == f64::NEG_INFINITY {
        return "-Infinity".to_string();
    }
    if value == 0.0 {
        // Both +0 and -0 print as "0".
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        return format!("{value:.0}");
    }
    // JS switches to exponential notation at >=1e21 and <1e-6, and writes a
    // positive exponent with `+`. Rust's LowerExp is the same shortest
    // mantissa without that plus sign.
    if value.abs() >= 1e21 || value.abs() < 1e-6 {
        let text = format!("{value:e}");
        if let Some(index) = text.find('e') {
            let (mantissa, exponent) = text.split_at(index);
            let exponent = &exponent[1..];
            if !exponent.starts_with('-') {
                return format!("{mantissa}e+{exponent}");
            }
            return text;
        }
    }
    format!("{value}")
}
