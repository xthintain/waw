//! SSE framing and cursor resolution for `GET /events`.
//!
//! Node writes each buffered frame as `id: <seq>\ndata: <json>\n\n` and every
//! ephemeral frame (bootstrap, ping) as `data: <json>\n\n` without an id
//! (`writeSse`/`writeFrame` in `tui/src/host/http-host.ts` and
//! `tui/src/host/asset-routes.ts`).
//!
//! Cursor rules, in the order Node applies them:
//! 1. `Last-Event-ID` wins over `?after=` (a browser retrying its original URL
//!    still carries the stale `?after=` from when the EventSource was created).
//! 2. `after=-1` means "only frames published from now on" (instance switch).
//! 3. A positive value is floored; anything else replays from the start.

use percent_encoding::percent_decode_str;
use serde_json::{json, Map, Value};

use crate::event_hub::HostFrame;
use crate::identity::HostIdentity;

/// Standard reconnect header sent by `EventSource`.
pub const LAST_EVENT_ID_HEADER: &str = "last-event-id";

/// Turn the reconnect cursor into a frame sequence number.
pub fn resolve_after(last_event_id: Option<&str>, after_query: Option<&str>, latest: u64) -> u64 {
    // `Option::or` is the Node `??`: an empty header is a value, not absence.
    let Some(raw) = last_event_id.or(after_query) else {
        return 0;
    };
    let Ok(value) = raw.trim().parse::<f64>() else {
        return 0;
    };
    if !value.is_finite() {
        return 0;
    }
    if value == -1.0 {
        latest
    } else if value > 0.0 {
        value.floor() as u64
    } else {
        0
    }
}

/// First occurrence of `key` in a raw query string, percent-decoded.
pub fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    let query = query?;
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
        if decimal_form(name) == key {
            return Some(decimal_form(value));
        }
    }
    None
}

/// `URLSearchParams` decoding: `+` is a space, then percent escapes.
fn decimal_form(raw: &str) -> String {
    let plus_decoded = raw.replace('+', " ");
    percent_decode_str(&plus_decoded)
        .decode_utf8_lossy()
        .into_owned()
}

/// `id: <seq>\ndata: <json>\n\n`.
pub fn buffered_frame(frame: &HostFrame) -> String {
    format!("id: {}\ndata: {}\n\n", frame.seq, compact(&frame.event))
}

/// `data: <json>\n\n` — bootstrap and ping frames carry no id.
pub fn ephemeral_frame(event: &Value) -> String {
    format!("data: {}\n\n", compact(event))
}

fn compact(value: &Value) -> String {
    // A `serde_json::Value` always serializes; the fallback keeps this
    // function total instead of panicking inside a stream task.
    serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
}

/// First screen frame: current cursor, oldest replayable frame, gap flag.
pub fn bootstrap_start(identity: &HostIdentity, latest: u64, oldest: u64, gap: bool) -> Value {
    let mut map = Map::new();
    map.insert("type".to_owned(), json!("host"));
    map.insert("state".to_owned(), json!("ready"));
    map.insert("instance".to_owned(), json!(identity.instance));
    map.insert("cursor".to_owned(), json!(latest));
    map.insert("oldest".to_owned(), json!(oldest));
    map.insert("bootstrap".to_owned(), json!("start"));
    if gap {
        map.insert("gap".to_owned(), json!(true));
    }
    Value::Object(map)
}

/// First screen terminator; anything published after it is newer than the
/// snapshot the client just received.
pub fn bootstrap_done(identity: &HostIdentity) -> Value {
    json!({
        "type": "host",
        "state": "ready",
        "instance": identity.instance,
        "bootstrap": "done",
    })
}

/// Ephemeral liveness frame, broadcast every `ping_interval`.
///
/// Node's `broadcastPing` sends exactly `{type, state, instance}`; unlike
/// `/health` there is no `service` or `protocol` field.
pub fn ping(identity: &HostIdentity) -> Value {
    json!({
        "type": "host",
        "state": "ready",
        "instance": identity.instance,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_event_id_beats_the_query_string() {
        assert_eq!(resolve_after(Some("7"), Some("0"), 9), 7);
        assert_eq!(resolve_after(None, Some("7"), 9), 7);
        assert_eq!(resolve_after(Some(""), Some("7"), 9), 0);
    }

    #[test]
    fn cursor_values_follow_the_node_rules() {
        assert_eq!(resolve_after(None, None, 9), 0);
        assert_eq!(resolve_after(None, Some("0"), 9), 0);
        assert_eq!(resolve_after(None, Some("-1"), 9), 9);
        assert_eq!(resolve_after(None, Some("2.9"), 9), 2);
        assert_eq!(resolve_after(None, Some("-2"), 9), 0);
        assert_eq!(resolve_after(None, Some("nope"), 9), 0);
        assert_eq!(resolve_after(None, Some("Infinity"), 9), 0);
        assert_eq!(resolve_after(None, Some(" 3 "), 9), 3);
    }

    #[test]
    fn query_parameters_are_decoded_like_urlsearchparams() {
        let query = Some("x=1&after=%32%2E9&after=5&plus=a+b");
        assert_eq!(query_param(query, "after").as_deref(), Some("2.9"));
        assert_eq!(query_param(query, "plus").as_deref(), Some("a b"));
        assert_eq!(query_param(query, "missing"), None);
    }

    #[test]
    fn buffered_frames_carry_an_id_and_ephemeral_frames_do_not() {
        let frame = HostFrame {
            seq: 12,
            event: json!({"type": "block", "block": {"kind": "text", "text": "hi\nthere"}}),
        };
        assert_eq!(
            buffered_frame(&frame),
            "id: 12\ndata: {\"type\":\"block\",\"block\":{\"kind\":\"text\",\"text\":\"hi\\nthere\"}}\n\n"
        );
        let ping = json!({"type": "host", "state": "ready"});
        assert_eq!(
            ephemeral_frame(&ping),
            "data: {\"type\":\"host\",\"state\":\"ready\"}\n\n"
        );
    }

    #[test]
    fn bootstrap_frames_match_the_node_key_order() {
        let identity = HostIdentity::new(4242, "4242-1");
        assert_eq!(
            serde_json::to_string(&bootstrap_start(&identity, 9, 3, false)).expect("start"),
            r#"{"type":"host","state":"ready","instance":"4242-1","cursor":9,"oldest":3,"bootstrap":"start"}"#
        );
        assert_eq!(
            serde_json::to_string(&bootstrap_start(&identity, 9, 3, true)).expect("gap"),
            r#"{"type":"host","state":"ready","instance":"4242-1","cursor":9,"oldest":3,"bootstrap":"start","gap":true}"#
        );
        assert_eq!(
            serde_json::to_string(&bootstrap_done(&identity)).expect("done"),
            r#"{"type":"host","state":"ready","instance":"4242-1","bootstrap":"done"}"#
        );
        assert_eq!(
            serde_json::to_string(&ping(&identity)).expect("ping"),
            r#"{"type":"host","state":"ready","instance":"4242-1"}"#
        );
    }
}
