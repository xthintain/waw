//! `waw-agent-service`: the Phase 3 HTTP surface.
//!
//! This crate starts with the read-only/identity-critical endpoints the SPA
//! needs before a run: health, the frozen tool catalogue, and session
//! list/create/delete. The agent run loop and `/agent` WebSocket are added on
//! top of the same state; no TypeScript service is replaced by this binary.
//!
//! Authentication is the frozen HS256 access token, verified with the same
//! `waw-auth` codec the gateway uses. Errors mirror Nest's exception envelope:
//! `{ statusCode, message, requestId }`.

pub mod agent;
pub mod api;
pub mod catalog;
pub mod config;
pub mod history;
pub mod host_tools;
pub mod llm;
pub mod plan;
pub mod prompts;
pub mod resume;
pub mod run_entry;
pub mod search_context;
pub mod shell_policy;
pub mod ws;

pub use agent::AgentRuntime;
pub use api::{router, AgentServiceState};
pub use catalog::ToolCatalog;
pub use config::AgentServiceConfig;
pub use llm::HubLlm;
