//! `waw-contracts`: the only Rust-side wire type surface for the WAW backend
//! rewrite.
//!
//! `packages/shared-types` stays the cross-language source of truth; this crate
//! mirrors its JSON names and optional/null semantics field by field so the
//! Node and Rust sides can be compared with fixtures rather than eyeballed.
//! Everything here is plain serde with no I/O, database, or transport
//! dependencies (PLAN.md §1.1: `waw-contracts` is the leaf every crate may
//! depend on).
//!
//! Conventions:
//! - TS `foo?: T` maps to `Option<T>` plus `skip_serializing_if`, so an absent
//!   field round-trips as absent.
//! - TS `foo: T | null` maps to `Option<T>` **without** skipping, so `null`
//!   survives a round-trip.
//! - TS `foo?: T | null` maps to `Option<T>` plus `skip_serializing_if`.
//!   TypeScript treats absent and `null` identically for these fields, so the
//!   canonical Rust output omits the key instead of emitting `null`; this is
//!   the only place the two languages differ textually, and not semantically.
//! - TS `unknown` maps to [`serde_json::Value`].
//! - Enums use the exact lowercase wire spellings; `hard-limit` is spelled out
//!   explicitly because it is the one hyphenated value.
//!
//! Batch 1 freeze: do not "tidy" a name or an optional marker here without
//! changing `packages/shared-types` first (SPEC.md §1.1).

pub mod agent_control;
pub mod agent_events;
pub mod attachments;
pub mod auth;
pub mod health;
pub mod hitl;
pub mod llm;
pub mod session;
pub mod tools;
pub mod tui_host;
pub mod workspace;

pub use agent_control::*;
pub use agent_events::*;
pub use attachments::*;
pub use auth::*;
pub use health::*;
pub use hitl::*;
pub use llm::*;
pub use session::*;
pub use tools::*;
pub use tui_host::*;
pub use workspace::*;

/// Tool name on the run-binding `tool_call` frame. It carries no executable
/// tool; it tells the client which `sessionId` the new `requestId` belongs to.
pub const SESSION_BINDING_TOOL: &str = "session";

/// Sentinel `callId` on the same frame. Real tool calls never use it.
pub const SESSION_BINDING_CALL_ID: &str = "session";
