//! Host configuration: bind host, port, coalescing window, replay capacity,
//! and ping cadence.
//!
//! Defaults mirror `tui/src/host/http-host.ts`:
//! - `WAW_TUI_HOST_BIND` (default `127.0.0.1`)
//! - `WAW_TUI_HOST_PORT` (default `5191`; `0`/garbage falls back, like
//!   `Number(...) || 5191`)
//! - 50 ms delta coalescing, 2048-frame replay ring, 4 s liveness ping.
//!
//! Tests construct [`HostConfig`] directly or bind `:0`; the binary is the
//! only place that defaults to 5191.

use std::env;
use std::time::Duration;

/// Node's historical host port.
pub const DEFAULT_PORT: u16 = 5191;
/// Node's default bind address.
pub const DEFAULT_BIND: &str = "127.0.0.1";
/// Delta coalescing window (`TOKEN_COALESCE_MS`).
pub const DEFAULT_COALESCE_MS: u64 = 50;
/// Replay ring capacity (`DEFAULT_CAPACITY` in `event-hub.ts`).
pub const DEFAULT_BUFFER_CAPACITY: usize = 2048;
/// Liveness ping cadence (`pingTimer` in `http-host.ts`).
pub const DEFAULT_PING_MS: u64 = 4_000;

/// Everything the HTTP host needs to start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostConfig {
    /// Bind host, without a port (`127.0.0.1`, `::1`, …).
    pub bind: String,
    pub port: u16,
    /// Consecutive text/thinking deltas are merged for this long.
    pub coalesce_ms: u64,
    /// How many published frames remain replayable.
    pub buffer_capacity: usize,
    /// How often an ephemeral `host` ping is broadcast to SSE clients.
    pub ping_interval: Duration,
}

impl Default for HostConfig {
    fn default() -> Self {
        Self {
            bind: DEFAULT_BIND.to_owned(),
            port: DEFAULT_PORT,
            coalesce_ms: DEFAULT_COALESCE_MS,
            buffer_capacity: DEFAULT_BUFFER_CAPACITY,
            ping_interval: Duration::from_millis(DEFAULT_PING_MS),
        }
    }
}

impl HostConfig {
    /// Read `WAW_TUI_HOST_BIND` / `WAW_TUI_HOST_PORT`.
    pub fn from_env() -> Self {
        Self::from_values(
            env::var("WAW_TUI_HOST_BIND").ok(),
            env::var("WAW_TUI_HOST_PORT").ok(),
        )
    }

    /// Testable form of [`Self::from_env`].
    pub fn from_values(bind: Option<String>, port: Option<String>) -> Self {
        let mut config = Self::default();
        if let Some(bind) = bind.map(|value| value.trim().to_owned()) {
            if !bind.is_empty() {
                config.bind = bind;
            }
        }
        // Node uses `Number(raw) || 5191`: invalid input and 0 both fall back.
        if let Some(port) = port
            .map(|value| value.trim().to_owned())
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|port| *port > 0)
        {
            config.port = port;
        }
        config
    }

    /// `host:port`, bracketing IPv6 literals the way Node's server does.
    pub fn bind_spec(&self) -> String {
        let host = self.bind.trim();
        let host = if host.is_empty() { DEFAULT_BIND } else { host };
        if host.contains(':') && !host.starts_with('[') {
            format!("[{host}]:{}", self.port)
        } else {
            format!("{host}:{}", self.port)
        }
    }

    /// Apply `--port <n>` / `--port=<n>` / `--bind <host>` / `--bind=<host>`.
    ///
    /// Unknown arguments are refused rather than ignored: a typo must not
    /// silently start a host on the default port.
    pub fn apply_args<I>(mut self, args: I) -> Result<Self, String>
    where
        I: IntoIterator<Item = String>,
    {
        let mut iter = args.into_iter();
        while let Some(arg) = iter.next() {
            if let Some(value) = arg.strip_prefix("--port=") {
                self.port = parse_port(value)?;
            } else if arg == "--port" {
                let value = iter
                    .next()
                    .ok_or_else(|| "--port needs a value".to_owned())?;
                self.port = parse_port(&value)?;
            } else if let Some(value) = arg.strip_prefix("--bind=") {
                let value = value.trim();
                if value.is_empty() {
                    return Err("--bind needs a value".to_owned());
                }
                self.bind = value.to_owned();
            } else if arg == "--bind" {
                let value = iter
                    .next()
                    .ok_or_else(|| "--bind needs a value".to_owned())?;
                let value = value.trim();
                if value.is_empty() {
                    return Err("--bind needs a value".to_owned());
                }
                self.bind = value.to_owned();
            } else {
                return Err(format!("unknown argument: {arg}"));
            }
        }
        Ok(self)
    }
}

fn parse_port(raw: &str) -> Result<u16, String> {
    let port = raw
        .trim()
        .parse::<u16>()
        .map_err(|_| format!("invalid port: {raw}"))?;
    if port == 0 {
        return Err("port must be 1..=65535".to_owned());
    }
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_the_node_host() {
        let config = HostConfig::default();
        assert_eq!(config.bind, "127.0.0.1");
        assert_eq!(config.port, 5191);
        assert_eq!(config.coalesce_ms, 50);
        assert_eq!(config.buffer_capacity, 2048);
        assert_eq!(config.ping_interval, Duration::from_millis(4_000));
        assert_eq!(config.bind_spec(), "127.0.0.1:5191");
    }

    #[test]
    fn env_values_override_defaults_and_garbage_falls_back() {
        let config = HostConfig::from_values(Some("0.0.0.0".into()), Some("9000".into()));
        assert_eq!(config.bind, "0.0.0.0");
        assert_eq!(config.port, 9000);

        let fallback = HostConfig::from_values(Some("  ".into()), Some("nope".into()));
        assert_eq!(fallback.bind, "127.0.0.1");
        assert_eq!(fallback.port, 5191);

        let zero = HostConfig::from_values(None, Some("0".into()));
        assert_eq!(zero.port, 5191);
    }

    #[test]
    fn ipv6_bind_is_bracketed_once() {
        let config = HostConfig {
            bind: "::1".into(),
            ..Default::default()
        };
        assert_eq!(config.bind_spec(), "[::1]:5191");
        let config = HostConfig {
            bind: "[::1]".into(),
            ..Default::default()
        };
        assert_eq!(config.bind_spec(), "[::1]:5191");
    }

    #[test]
    fn arguments_override_env_values() {
        let config = HostConfig::default()
            .apply_args(["--port".into(), "8123".into(), "--bind=localhost".into()])
            .expect("valid args");
        assert_eq!(config.port, 8123);
        assert_eq!(config.bind, "localhost");
        assert_eq!(config.bind_spec(), "localhost:8123");
    }

    #[test]
    fn bad_arguments_are_refused() {
        assert!(HostConfig::default()
            .apply_args(["--port=0".into()])
            .is_err());
        assert!(HostConfig::default().apply_args(["--port".into()]).is_err());
        assert!(HostConfig::default().apply_args(["--wat".into()]).is_err());
    }
}
