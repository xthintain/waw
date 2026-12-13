//! TUI / Desktop host stdio protocol: **newline-delimited JSON**, one object per
//! line (not the 4-byte length prefix used by `waw-tools` / `bdy-core`).
//!
//! Mirrors `tui/src/host/protocol.ts` exactly. `HostOutbound::Event` carries the
//! kernel's own event object as raw JSON, which is what keeps this contract a
//! transport leaf rather than a second event model.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// One stdin line (client → host).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HostInbound {
    Run {
        prompt: String,
    },
    Queue {
        text: String,
    },
    Respond {
        id: String,
        answer: String,
    },
    Cancel,
    NewSession,
    Compact,
    SetReasoning {
        effort: String,
    },
    SetModule {
        id: String,
        enabled: bool,
    },
    Ping,
    /// A line whose `type` this build does not know. The stdio host answers
    /// `error: "unknown type"` and keeps reading instead of dying.
    #[serde(other)]
    Unknown,
}

/// One stdout line (host → client).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum HostOutbound {
    Ready,
    Pong,
    Event {
        event: Value,
    },
    Ok {
        op: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result: Option<Value>,
    },
    Error {
        message: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        op: Option<String>,
    },
}
