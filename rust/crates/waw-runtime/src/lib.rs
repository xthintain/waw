//! `waw-runtime`: concrete adapters that wire the pure agent core to WAW
//! infrastructure.
//!
//! The core crate (`waw-agent`) deliberately has no database, provider, or
//! transport dependency. This crate is the composition layer used by the
//! future agent-service and TUI host: it maps the core's [`SessionStore`]
//! port onto the Prisma-compatible `waw_session_memory` row.
//!
//! Batch 1 froze the row shape; the PG codec lives in
//! [`waw_db::memory`](waw_db::memory). This adapter preserves the UI
//! transcript, goal, and plan side-cars while replacing the LLM messages or
//! checkpoint, exactly like Node's `setLlmMessages` / `saveCheckpoint`.

pub mod session_store;

pub use session_store::{checkpoint_to_json, DbSessionStore};
