//! `waw-host`: the TUI / Desktop host skeleton.
//!
//! Mirrors the observable surface of `tui/src/host/` without replacing the
//! running Node host (SPEC §C8, TASKS T009):
//! - `GET /health` → the frozen TUI host identity
//!   `{ok, ready, instance, service:"tui-host", protocol:1, pid}`
//! - `GET /tools` → `{ tools: [...] }`, the inventory rows `/tools` serves
//! - `GET /events` → SSE with `id:` sequence numbers, `?after=` /
//!   `Last-Event-ID` replay, the `host` bootstrap frames, and ephemeral pings
//! - `POST /shutdown` → loopback-only graceful stop
//! - a **newline-delimited JSON** stdio host (`HostInbound` → `HostOutbound`).
//!   The 4-byte big-endian frame belongs to `waw-tools` / `bdy-core`, never to
//!   this host.
//! - a storage port ([`store::HostStore`]) reserved for the JSONL session log
//!   and the `meta.sqlite` tables. It is a declaration, not an implementation.
//!
//! Not in this crate yet (see the completion report): `/run`, `/sessions*`,
//! `/parallel*`, `/plan*`, `/goal*`, `/tasks*`, `/present*`, `/spec*`,
//! `/workflow*`, `/plugins*`, `/attachments*`, `/state`, and the kernel feed
//! itself. Tests bind `127.0.0.1:0`; nothing here takes port 5191.

pub mod config;
pub mod cors;
pub mod event_hub;
pub mod identity;
pub mod server;
pub mod shutdown;
pub mod sse;
pub mod stdio;
pub mod store;
pub mod tools;

pub use config::HostConfig;
pub use event_hub::{EventHub, EventHubOptions, HostFrame, HubSnapshot, LiveFrame};
pub use identity::{HostHealth, HostIdentity, HOST_PROTOCOL, HOST_SERVICE};
pub use server::{build_router, run, HostState};
pub use stdio::{run_stdio, run_stdio_with, NoopBackend, StdioBackend};
pub use store::HostStore;
pub use tools::{EmptyInventory, HostToolEntry, StaticInventory, ToolInventory};
