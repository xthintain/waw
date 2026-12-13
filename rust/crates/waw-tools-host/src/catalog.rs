//! The `hello` catalogue snapshot.
//!
//! `native/waw-tools` advertises the tools its build can execute, and that
//! surface is deliberately smaller than the model-facing catalogue:
//!
//! - **39 names** are returned by `hello` today: 32 entries from
//!   `native/waw-tools/src/tools/mod.rs::catalog()`, six `bdy::*` tools served
//!   through `bdy-core`, and `skill::read` (dispatched specially by the
//!   runtime).
//! - The frozen WAW catalogue has **121 definitions**
//!   (`docx/fixtures/contracts/tool-catalog.json`); the remaining **82 tools
//!   stay in TypeScript** until their family reaches parity.
//!
//! A snapshot is therefore an execution surface, not the catalogue. Never use
//! it to decide which tools the model sees or to re-generate definition
//! digests: names, descriptions, usage and schemas still come from the TS
//! registry (SPEC A-04, AUDIT A-04).

use serde::{Deserialize, Serialize};

/// Names returned by the sidecar's `hello` method in the current build.
pub const SIDECAR_TOOL_COUNT: usize = 39;

/// Frozen catalogue entries that remain implemented in TypeScript.
pub const TS_ONLY_TOOL_COUNT: usize = 82;

/// Parsed result of one `hello` RPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HelloSnapshot {
    /// Framing protocol version reported by the sidecar.
    pub protocol: u32,
    /// Sidecar build version.
    pub version: String,
    /// Executable tool names, sorted by the sidecar.
    pub tools: Vec<String>,
}

impl HelloSnapshot {
    /// How many names this snapshot advertises.
    pub fn tool_count(&self) -> usize {
        self.tools.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn documents_the_39_to_121_gap() {
        assert_eq!(SIDECAR_TOOL_COUNT + TS_ONLY_TOOL_COUNT, 121);
    }

    #[test]
    fn parses_a_hello_result() {
        let snapshot: HelloSnapshot = serde_json::from_value(serde_json::json!({
            "protocol": 1,
            "version": "0.1.0",
            "tools": ["fs::read_file", "misc::echo"],
        }))
        .unwrap();
        assert_eq!(snapshot.protocol, 1);
        assert_eq!(snapshot.tool_count(), 2);
    }

    #[test]
    fn rejects_a_result_without_tools() {
        let error = serde_json::from_value::<HelloSnapshot>(serde_json::json!({
            "protocol": 1,
            "version": "0.1.0",
        }))
        .unwrap_err();
        assert!(error.to_string().contains("tools"));
    }
}
