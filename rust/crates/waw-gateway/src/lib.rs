//! `waw-gateway`: axum skeleton of the WAW browser entry point.
//!
//! Responsibilities mirror `services/gateway/src` without changing the Node
//! process in this batch (SPEC §1.9, TASKS T005):
//! - `GET /health` → frozen `{status, requestId, service:"gateway"}` body
//! - SPA static files + `index.html` fallback behind `WEB_DIST`
//! - `/api` reverse proxy to auth-service / agent-service
//! - `/agent` WebSocket reverse proxy that is byte-transparent 1:1
//! - APP-level JWT guard compatible with existing access tokens
//! - pathname-only logging (never `?token=`)
//!
//! Deliberate non-goals in this crate: the 50 ms stream coalescer (belongs to
//! `waw-agent` / the TUI `EventHub`), upload / object-storage handlers, and
//! binding the production port. The binary exists for later phases; tests bind
//! `127.0.0.1:0`.

pub mod auth;
pub mod config;
pub mod guard;
pub mod health;
pub mod logging;
pub mod proxy;
pub mod server;
pub mod spa;
pub mod state;
pub mod ws;

pub use config::{GatewayConfig, Upstream};
pub use server::{build_router, run};
pub use state::AppState;
