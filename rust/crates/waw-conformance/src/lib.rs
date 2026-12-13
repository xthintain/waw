//! `waw-conformance`: black-box conformance harness for Node → Rust parity.
//!
//! Batch 1 scope (TASKS.md T012): run HTTP / SSE / WebSocket fixtures against a
//! baseline URL and a candidate URL, compare status, selected headers, and
//! structurally-normalized JSON / event sequences, and emit a JSON report with
//! the exact commands, base URLs, and schema versions.
//!
//! Design constraints:
//!
//! - **Zero dependencies.** T001 owns `rust/Cargo.lock`; adding `serde_json`
//!   or `reqwest` would rewrite it. JSON, HTTP/1.1, SSE, and the WebSocket
//!   handshake/frame codec are implemented locally, and HTTPS is rejected with
//!   an explicit error rather than silently skipped.
//! - **Finite normalization.** Only request ids / per-request UUIDs and freshly
//!   issued tokens may differ between sides; see [`normalize`]. Any other
//!   difference fails the case, and the allow-list is validated at load time.
//! - **Fail closed.** Unknown suite schema versions, case kinds, keys, or
//!   normalization targets are configuration errors, not skipped cases.
//! - **Self-test first.** Batch 1 ships no live-service dependency; the gate
//!   (`scripts/rust-conformance/run.sh --self-test`) starts two loopback stub
//!   servers and exercises health, the auth flow, SSE, and WS event sequences.
//!
//! Typical library use:
//!
//! ```no_run
//! use std::time::Duration;
//! use waw_conformance::{harness::{run_suite, HarnessConfig}, http::BaseUrl, suite::Suite};
//!
//! let suite = Suite::from_json_str(include_str!("../fixtures/self-test-suite.json")).unwrap();
//! let config = HarnessConfig {
//!     baseline: BaseUrl::parse("http://127.0.0.1:18080").unwrap(),
//!     candidate: BaseUrl::parse("http://127.0.0.1:18081").unwrap(),
//!     timeout: Duration::from_secs(5),
//!     mode: "run".to_owned(),
//!     argv: std::env::args().collect(),
//!     cwd: std::env::current_dir().unwrap().display().to_string(),
//!     gate_command: None,
//! };
//! let report = run_suite(&suite, &config);
//! assert_eq!(report.summary().cases, suite.cases.len());
//! ```

pub mod case;
pub mod codec;
pub mod compare;
pub mod error;
pub mod harness;
pub mod http;
pub mod http_case;
pub mod json;
mod json_parse;
pub mod normalize;
pub mod report;
pub mod self_test;
pub mod sse;
pub mod stream;
pub mod stub;
pub mod suite;
pub mod ws;

/// Crate identifier retained from the T001 stub.
pub const CRATE_NAME: &str = "waw-conformance";
