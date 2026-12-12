use chrono::{SecondsFormat, Utc};
use serde_json::Value;
use std::path::Path;

use super::result::{arg_string, js_number, js_string, number_to_string, ToolResult};

pub fn echo(args: &Value, _root: &Path) -> ToolResult {
    ToolResult::bare_text(arg_string(args, "text"))
}

pub fn calc(args: &Value, _root: &Path) -> ToolResult {
    let a = js_number(args.get("a"));
    let b = js_number(args.get("b"));
    let op = args
        .get("op")
        .map(js_string)
        .unwrap_or_else(|| "undefined".to_string());
    let value = match op.as_str() {
        "add" => a + b,
        "sub" => a - b,
        "mul" => a * b,
        "div" => {
            if b == 0.0 {
                return ToolResult::error("division by zero");
            }
            a / b
        }
        _ => return ToolResult::error(format!("unknown op: {op}")),
    };
    ToolResult::text(number_to_string(value))
}

pub fn now(_args: &Value, _root: &Path) -> ToolResult {
    ToolResult::text(Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calc_uses_js_number_spelling() {
        let root = Path::new(".");
        assert_eq!(
            serde_json::to_value(calc(
                &serde_json::json!({"a": 1, "op": "div", "b": 4}),
                root
            ))
            .unwrap()["content"][0]["text"],
            "0.25"
        );
        assert_eq!(number_to_string(1e21), "1e+21");
        assert_eq!(number_to_string(1e-7), "1e-7");
        assert!(
            serde_json::to_value(calc(
                &serde_json::json!({"a": 1, "op": "div", "b": 0}),
                root
            ))
            .unwrap()["isError"]
                == true
        );
    }

    #[test]
    fn echo_preserves_raw_text() {
        let result = echo(
            &serde_json::json!({"text": "line 1\nline 2"}),
            Path::new("."),
        );
        assert_eq!(
            serde_json::to_value(result).unwrap()["content"][0]["text"],
            "line 1\nline 2"
        );
    }
}
