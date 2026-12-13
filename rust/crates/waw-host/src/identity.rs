//! What `/health` says about this process, and what the desktop expects.
//!
//! Mirrors `tui/src/host/host-identity.ts` and the `/health` body in
//! `tui/src/host/asset-routes.ts`:
//!
//! ```json
//! {"ok":true,"ready":true,"instance":"<pid>-<unix-ms>",
//!  "service":"tui-host","protocol":1,"pid":1234}
//! ```
//!
//! The Tauri supervisor (`desktop/agent-desktop/src-tauri/src/tui_host.rs`)
//! adopts a listener only when `service == "tui-host"`, and parses the pid from
//! `pid` (falling back to the prefix of `instance`). All of those fields are
//! part of the frozen contract.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Service name asserted before the desktop adopts a host.
pub const HOST_SERVICE: &str = "tui-host";

/// Host wire protocol version. Bumped only when the event/route contract
/// changes in a way an older desktop cannot read.
pub const HOST_PROTOCOL: u32 = 1;

/// The process a host instance identifies itself as.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostIdentity {
    /// `<pid>-<unix-ms>`; the pid prefix is what the supervisor reads.
    pub instance: String,
    pub pid: u32,
}

impl HostIdentity {
    /// Identity with an explicit instance string (tests use this).
    pub fn new(pid: u32, instance: impl Into<String>) -> Self {
        Self {
            instance: instance.into(),
            pid,
        }
    }

    /// `<pid>-<unix-ms>` exactly like Node's `${process.pid}-${Date.now()}`.
    pub fn for_process(pid: u32, unix_ms: u128) -> Self {
        Self::new(pid, format!("{pid}-{unix_ms}"))
    }

    /// Identify this process.
    pub fn system() -> Self {
        let pid = std::process::id();
        let unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_millis())
            .unwrap_or_default();
        Self::for_process(pid, unix_ms)
    }
}

/// Exact `GET /health` body served by the TUI host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostHealth {
    pub ok: bool,
    pub ready: bool,
    pub instance: String,
    pub service: String,
    pub protocol: u32,
    pub pid: u32,
}

impl HostHealth {
    /// Healthy body for `identity`.
    pub fn from_identity(identity: &HostIdentity) -> Self {
        Self {
            ok: true,
            ready: true,
            instance: identity.instance.clone(),
            service: HOST_SERVICE.to_owned(),
            protocol: HOST_PROTOCOL,
            pid: identity.pid,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_matches_the_node_shape() {
        let identity = HostIdentity::for_process(4242, 1_793_794_344_315);
        assert_eq!(identity.instance, "4242-1793794344315");
        assert_eq!(identity.pid, 4242);
    }

    #[test]
    fn health_body_is_frozen() {
        let identity = HostIdentity::for_process(4242, 1_793_794_344_315);
        let body = HostHealth::from_identity(&identity);
        assert_eq!(
            serde_json::to_string(&body).expect("serialize"),
            r#"{"ok":true,"ready":true,"instance":"4242-1793794344315","service":"tui-host","protocol":1,"pid":4242}"#
        );
    }
}
