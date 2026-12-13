//! `waw-tools-host`: lifecycle and wire protocol for the `native/waw-tools`
//! sidecar.
//!
//! Batch 1 (T007) implements the host side of the existing tool sidecar; the
//! Node process is untouched and no traffic is routed here yet.
//!
//! ## Wire protocol
//!
//! - One child per host, spawned lazily on the first request as
//!   `waw-tools --token <uuid>`. The same token is echoed in every request
//!   frame, and the child rejects a mismatch.
//! - A frame is a 4-byte big-endian body length followed by one UTF-8 JSON
//!   object; the limit is [`MAX_FRAME`] (16 MiB). Requests are
//!   `{id, method, token, params?}`, replies `{id, ok, result?, error?}`.
//! - Requests are correlated by UUID, so a slow call never blocks a fast one
//!   and replies may arrive in any order. The sidecar runs each call on its
//!   own thread for the same reason.
//! - A reply body that is not JSON is skipped (it cannot be matched); a frame
//!   length of zero or above the limit is fatal and fails every pending call.
//!   Child exit also fails every pending call; the next request respawns.
//! - The timeout message is exactly `${method} timed out after ${timeoutMs}ms`.
//!   A timeout first sends a `cancel` frame for that request id.
//! - Cancelling an in-flight call sends `cancel` but keeps waiting: the
//!   sidecar's own result (or the timeout) settles the call, so the model sees
//!   the same result the TS client would produce. An already-cancelled token
//!   fails with `aborted` before anything is sent.
//!
//! ## Catalogue boundary (A-04)
//!
//! `hello` advertises only the tools the sidecar build executes: **39 names**
//! today (32 registry entries, six `bdy::*`, and `skill::read`). The frozen
//! catalogue has **121 definitions**; the other **82 tools remain implemented
//! in TypeScript**. [`HelloSnapshot`] is an execution surface, never the
//! model-facing catalogue: definitions, approvals, deny-lists and path policy
//! stay in the host policy layer, and this crate deliberately implements none
//! of them.
//!
//! TypeScript parity memories for the wire/error behaviour come from
//! `tui/src/host/native-tools/waw-tools.ts`.

pub mod cancel;
pub mod catalog;
pub mod client;
pub mod discovery;
pub mod error;
pub mod frame;

pub use cancel::CancellationToken;
pub use catalog::{HelloSnapshot, SIDECAR_TOOL_COUNT, TS_ONLY_TOOL_COUNT};
pub use client::{CallOptions, WawToolsHost, DEFAULT_TIMEOUT};
pub use discovery::{resolve_waw_tools_binary, DiscoveryOptions};
pub use error::HostError;
pub use frame::{decode_frame, encode_frame, FrameError, MAX_FRAME};
