//! `waw-runtime`: concrete adapters that wire the pure agent core to WAW
//! infrastructure.
//!
//! The core crate (`waw-agent`) deliberately has no database, provider, or
//! transport dependency. This crate is the composition layer used by the
//! future agent-service and TUI host:
//!
//! - [`ConversationMemory`] implements Node's L1 + 300 ms debounce + optional
//!   L2 cache policy over the PG snapshot codec;
//! - [`DbSessionStore`] maps the agent's `SessionStore` port onto that memory
//!   facade;
//! - [`WawToolsExecutor`] maps the agent's `ToolExecutor` port onto the
//!   `native/waw-tools` sidecar.
//!
//! Batch 1 froze the row and sidecar shapes; this crate only composes them.

pub mod memory;
pub mod redis_cache;
pub mod session_store;
pub mod tools;

pub use memory::{
    CacheError, ConversationMemory, NoopCache, SnapshotCache, SnapshotStore, DEFAULT_DEBOUNCE_MS,
    DEFAULT_IDLE_TTL_MS,
};
pub use redis_cache::{memory_redis_key, RedisSnapshotCache, DEFAULT_REDIS_TTL_SECONDS};
pub use session_store::{checkpoint_to_json, DbSessionStore};
pub use tools::{definitions_from_catalog, WawToolsExecutor};
