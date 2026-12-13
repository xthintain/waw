//! `waw-auth`: axum auth-service with local auth, JWT, and refresh rotation.
//!
//! This crate is the Rust port of `services/auth-service`. The observable
//! HTTP surface is frozen against the Node process; tests assert the exact
//! success bodies, status codes, nested error bodies, JWT claims, and refresh
//! rotation behavior.
//!
//! # Contract highlights (SPEC.md §C3, A1; TASKS.md T004)
//!
//! - Service-internal paths are `/auth/*`; the gateway exposes `/api/auth/*`.
//! - Password policy messages, bcrypt cost 10, and **truncating** bcrypt
//!   semantics match Node (`bcrypt::hash` / `bcrypt::verify`, never the
//!   `non_truncating_*` helpers).
//! - JWTs are HS256 with the claim order `sub,email,type,jti,iat,exp` and the
//!   default TTLs `15m` / `7d`.
//! - Refresh tokens are stored as SHA-256 hex digests and compared in
//!   constant time, exactly like `token-hash.ts`.
//! - The `"User"` relation lives in the runtime-resolved auth schema; the
//!   binary resolves it with `current_schema()` / `to_regclass` through
//!   [`waw_db`] and refuses to start on ambiguity.
//! - Secrets come only from the process environment. Tokens, passwords, and
//!   query strings never enter logs; request logging records the pathname
//!   only.
//!
//! # Recorded deviations from the Node baseline
//!
//! 1. **Parallel refresh has no compare-and-swap.** `waw-db` (T003) exposes
//!    only an unconditional `update_refresh_token_hash`, and this task may not
//!    modify that crate. The service therefore preserves Node's outcome: N
//!    concurrent refreshes that read the same stored hash can all succeed, and
//!    after they settle only the refresh token whose digest was written last
//!    remains usable. This is tested with N=8 and documented here instead of
//!    silently claiming single-use semantics.
//! 2. **No `.env` auto-loading.** Node's `bootstrapEnv()` reads
//!    `services/auth-service/.env` and the repository-root `.env`; this crate
//!    reads the process environment only, so secrets are never read from disk
//!    here. Deployments pass the same variables through systemd/`EnvironmentFile`.
//! 3. **HS256 is the only accepted algorithm.** Node's `jsonwebtoken` would
//!    also verify HS384/HS512 for a string secret; this service signs and
//!    verifies HS256 only (same as the Rust gateway verifier).
//! 4. **TTL strings are validated at startup.** Node fails lazily on the first
//!    sign; the Rust process refuses to boot with an unparseable TTL.
//! 5. **Malformed JSON bodies** map to the documented nested 400/401 bodies
//!    instead of Fastify's parser error path.

pub mod api;
pub mod config;
pub mod error;
pub mod jwt;
pub mod password;
pub mod service;
pub mod store;
pub mod token_hash;

pub use config::{AuthConfig, ConfigError};
pub use error::{AuthError, AuthErrorCode};
pub use jwt::{JwtCodec, JwtPayload, JwtVerifyError, TokenType};
pub use service::{AccessIdentity, AuthService, Clock, SystemClock};
pub use store::{DbUserStore, StoreFuture, UserStore};
