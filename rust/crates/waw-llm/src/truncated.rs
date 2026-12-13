//! Closing a tool-call argument object the provider stopped writing mid-string.
//!
//! Port of `packages/llm-compat/src/wire/truncated-args.ts`. The only shape
//! accepted is the unambiguous one: the text stops while a STRING VALUE is
//! still open, at brace depth >= 1, with no dangling escape. Closing that string
//! and the open containers is deterministic; a call cut after a colon, comma, or
//! between keys could mean several different objects and is refused.
//!
//! The wire never decides on its own: the caller passes a per-tool allowlist
//! (side-effect-free metadata only), because `rm -rf /home/us` must not become a
//! complete command.

/// Close an argument payload that stopped inside a string value.
///
/// Returns the completed JSON text, or `None` when the prefix is not the
/// unambiguous shape described above (or still does not parse after closing).
pub fn close_truncated_json(text: &str) -> Option<String> {
    let raw = text.trim();
    if raw.is_empty() {
        return None;
    }

    let mut in_string = false;
    let mut escaped = false;
    let mut stack: Vec<char> = Vec::new();
    for ch in raw.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => stack.push(ch),
            '}' | ']' => {
                stack.pop();
            }
            _ => {}
        }
    }

    if !in_string || escaped || stack.is_empty() || has_incomplete_unicode_escape(raw) {
        return None;
    }

    let mut closed = String::with_capacity(raw.len() + stack.len() + 1);
    closed.push_str(raw);
    closed.push('"');
    for opener in stack.iter().rev() {
        closed.push(if *opener == '{' { '}' } else { ']' });
    }

    match serde_json::from_str::<serde_json::Value>(&closed) {
        // `typeof parsed === 'object'` in TS accepts arrays too.
        Ok(value) if value.is_object() || value.is_array() => Some(closed),
        _ => None,
    }
}

/// `/\\u[0-9a-fA-F]{0,3}$/`: a half-written `\u` escape cannot be closed
/// without changing the value.
fn has_incomplete_unicode_escape(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let mut hex_digits = 0;
    let mut index = bytes.len();
    while index > 0 && hex_digits < 4 {
        let byte = bytes[index - 1];
        if byte.is_ascii_hexdigit() {
            hex_digits += 1;
            index -= 1;
        } else {
            break;
        }
    }
    if hex_digits > 3 {
        return false;
    }
    // Need a literal `\u` immediately before the hex run.
    index >= 2 && bytes[index - 1] == b'u' && bytes[index - 2] == b'\\'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closes_a_cut_string_and_open_containers() {
        let raw = r#"{"command":"ls /home/us"#;
        let closed = close_truncated_json(raw).expect("closed");
        assert_eq!(closed, r#"{"command":"ls /home/us"}"#);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&closed).unwrap()["command"],
            "ls /home/us"
        );
    }

    #[test]
    fn closes_nested_array_and_object() {
        let closed = close_truncated_json(r#"{"items":["a","b"#).expect("closed");
        assert_eq!(closed, r#"{"items":["a","b"]}"#);
    }

    #[test]
    fn refuses_ambiguous_cut_points() {
        assert_eq!(close_truncated_json(r#"{"command":"#), None);
        assert_eq!(close_truncated_json(r#"{"command":,"#), None);
        assert_eq!(close_truncated_json(r#"{"command":123"#), None);
        assert_eq!(close_truncated_json(r#""abc"#), None);
        assert_eq!(close_truncated_json(""), None);
    }

    #[test]
    fn refuses_dangling_escapes_and_partial_unicode() {
        assert_eq!(close_truncated_json(r#"{"a":"x\"#), None);
        assert_eq!(close_truncated_json(r#"{"a":"\u12"#), None);
        assert!(close_truncated_json(r#"{"a":"ሴ"#).is_some());
    }

    #[test]
    fn closes_through_escaped_quotes_and_backslashes() {
        let closed = close_truncated_json(r#"{"a":"say \"hi\""#).expect("closed");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&closed).unwrap()["a"],
            r#"say "hi""#
        );
    }
}
