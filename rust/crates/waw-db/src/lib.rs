//! `waw-db`: sqlx pool and Prisma-compatible repositories for WAW.
//!
//! Batch 1 is repository-only: this crate contains **no DDL and no
//! migrations**. The canonical schema is frozen in `docx/fixtures/schema/`
//! from the Prisma datamodel (see that directory's README); Rust must read and
//! write the exact tables, columns, defaults, and IDs Prisma created.
//!
//! Compatibility rules implemented here (SPEC.md §C2, PLAN.md §2.2):
//!
//! - Prisma `cuid()` v1 IDs, plus the application-level session id shape
//!   (`s` + 10 lowercase hex) and the other application-generated ids.
//! - `TIMESTAMP(3)` columns decode as [`chrono::NaiveDateTime`] and are
//!   serialized explicitly as UTC ISO-8601 with millisecond precision and a
//!   `Z` suffix via [`datetime::format_prisma_datetime`].
//! - `updatedAt` is supplied explicitly on every write: the columns are
//!   `NOT NULL` with no database default.
//! - JSON columns are [`serde_json::Value`]; equality is structural because
//!   PostgreSQL `jsonb` does not preserve key order.
//! - The auth `User` relation is resolved at runtime from the `DATABASE_URL`
//!   `?schema=` parameter, `current_schema()`, and `to_regclass`; `auth.User`
//!   is never hardcoded.
//!
//! Queries are built with the runtime [`sqlx::query`] / [`sqlx::query_as`]
//! API. The `sqlx/macros` feature is not enabled, so `query!` compile-time
//! macros are unavailable by construction.

pub mod datetime;
pub mod db;
pub mod error;
pub mod ids;
pub mod json;
pub mod memory;
pub mod repos;
pub mod schema;

pub use datetime::{format_prisma_datetime, now_utc, truncate_to_millis};
pub use db::{Db, DbOptions, TxFuture};
pub use error::DbError;
pub use ids::{cuid, new_uuid, remote_target_id, session_id, workspace_project_id, CuidGenerator};
pub use memory::{
    decode_checkpoint_from_pg, encode_checkpoint_for_pg, pick_richer_snapshot, snapshot_richness,
    DecodedCheckpoint, MemoryError, MemorySnapshot, SessionMemoryService, StoredMemory,
    GOAL_STORE_KEY, PLAN_STORE_KEY,
};
pub use repos::*;
