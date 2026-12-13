//! Gateway configuration with Node-compatible defaults.
//!
//! Defaults mirror `services/gateway/src/main.ts` and
//! `services/gateway/src/config/config.ts`:
//! - bind `0.0.0.0`, port `PORT` (default `3000`)
//! - `AGENT_SERVICE_URL` (default `http://127.0.0.1:3001`)
//! - `AUTH_SERVICE_URL` (default `http://127.0.0.1:3002`)
//! - `WEB_DIST` resolved exactly like `resolve-web-dist.ts`
//! - Fastify body limit `55 * 1024 * 1024`
//! - permissive CORS (`app.enableCors()`)
//! - `JWT_SECRET` is required, exactly like the Node process.
//!
//! The values are plain struct fields so tests can build a config without
//! mutating the process environment; [`GatewayConfig::from_env`] is only used
//! by the binary entry point.

use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::time::Duration;

use http::Uri;
use thiserror::Error;

/// Node `app.listen(port, '0.0.0.0')` default port.
pub const DEFAULT_PORT: u16 = 3000;
/// Node gateway hardcodes this bind address.
pub const DEFAULT_HOST: &str = "0.0.0.0";
/// `services/gateway/src/main.ts` default for the `/agent` proxy.
pub const DEFAULT_AGENT_SERVICE_URL: &str = "http://127.0.0.1:3001";
/// `services/gateway/src/config/config.ts` default.
pub const DEFAULT_AUTH_SERVICE_URL: &str = "http://127.0.0.1:3002";
/// Fastify `bodyLimit: 55 * 1024 * 1024`.
pub const DEFAULT_BODY_LIMIT_BYTES: usize = 55 * 1024 * 1024;
/// How long a `/agent` upgrade may take before the gateway gives up.
pub const DEFAULT_WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Node Nest `enableCors()` is permissive by default.
pub const DEFAULT_CORS_PERMISSIVE: bool = true;

/// Environment variable names understood by the binary.
pub const ENV_JWT_SECRET: &str = "JWT_SECRET";
pub const ENV_PORT: &str = "PORT";
pub const ENV_HOST: &str = "WAW_GATEWAY_HOST";
pub const ENV_AGENT_SERVICE_URL: &str = "AGENT_SERVICE_URL";
pub const ENV_AUTH_SERVICE_URL: &str = "AUTH_SERVICE_URL";
pub const ENV_WEB_DIST: &str = "WEB_DIST";
pub const ENV_BODY_LIMIT_BYTES: &str = "WAW_GATEWAY_BODY_LIMIT_BYTES";
pub const ENV_CORS_PERMISSIVE: &str = "WAW_GATEWAY_CORS_PERMISSIVE";
pub const ENV_WS_HANDSHAKE_TIMEOUT_MS: &str = "WAW_GATEWAY_WS_HANDSHAKE_TIMEOUT_MS";

/// Configuration failure. Messages never contain the JWT secret.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("JWT_SECRET is required (see .env.example)")]
    MissingJwtSecret,
    #[error("{name} is invalid: {value}")]
    InvalidValue { name: &'static str, value: String },
    #[error("{name} must be an http:// URL: {value}")]
    UnsupportedScheme { name: &'static str, value: String },
}

/// Parsed downstream service base URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Upstream {
    scheme: String,
    authority: String,
    base_path: String,
}

impl Upstream {
    /// Parse a base URL. `https` is rejected on purpose: the Node gateway's
    /// `http.request` proxy is plain HTTP, and TLS is not part of the skeleton.
    pub fn parse(name: &'static str, raw: &str) -> Result<Self, ConfigError> {
        let uri: Uri = raw.parse().map_err(|_| ConfigError::InvalidValue {
            name,
            value: raw.to_owned(),
        })?;
        let scheme = uri.scheme_str().unwrap_or("http").to_ascii_lowercase();
        if scheme != "http" {
            return Err(ConfigError::UnsupportedScheme {
                name,
                value: raw.to_owned(),
            });
        }
        let authority = uri
            .authority()
            .ok_or_else(|| ConfigError::InvalidValue {
                name,
                value: raw.to_owned(),
            })?
            .to_string();
        let base_path = uri.path().trim_end_matches('/').to_owned();
        Ok(Self {
            scheme,
            authority,
            base_path,
        })
    }

    /// `host:port` used for the `Host` header and for WS TCP connects.
    pub fn authority(&self) -> &str {
        &self.authority
    }

    pub fn scheme(&self) -> &str {
        &self.scheme
    }

    pub fn base_path(&self) -> &str {
        &self.base_path
    }

    /// Build the absolute upstream URI for a gateway-relative path and query.
    ///
    /// `path_and_query` must start with `/`; the configured `base_path` is
    /// prepended the same way Node concatenates `baseUrl + path`.
    pub fn request_uri(&self, path_and_query: &str) -> Result<Uri, ConfigError> {
        let mut target = self.base_path.clone();
        if !path_and_query.starts_with('/') {
            target.push('/');
        }
        target.push_str(path_and_query);
        Uri::builder()
            .scheme(self.scheme.as_str())
            .authority(self.authority.as_str())
            .path_and_query(target)
            .build()
            .map_err(|_| ConfigError::InvalidValue {
                name: "upstream request path",
                value: path_and_query.to_owned(),
            })
    }
}

/// Fully resolved gateway configuration.
#[derive(Clone)]
pub struct GatewayConfig {
    pub bind: SocketAddr,
    pub agent_service_url: Upstream,
    pub auth_service_url: Upstream,
    pub jwt_secret: String,
    pub web_dist: Option<PathBuf>,
    pub body_limit_bytes: usize,
    pub cors_permissive: bool,
    pub ws_handshake_timeout: Duration,
}

impl fmt::Debug for GatewayConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("GatewayConfig")
            .field("bind", &self.bind)
            .field("agent_service_url", &self.agent_service_url)
            .field("auth_service_url", &self.auth_service_url)
            .field("jwt_secret", &"<redacted>")
            .field("web_dist", &self.web_dist)
            .field("body_limit_bytes", &self.body_limit_bytes)
            .field("cors_permissive", &self.cors_permissive)
            .field("ws_handshake_timeout", &self.ws_handshake_timeout)
            .finish()
    }
}

impl GatewayConfig {
    /// Load configuration from the process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        Self::from_lookup(|name| std::env::var(name).ok(), &cwd)
    }

    /// Load configuration from an injectable environment lookup.
    ///
    /// `JWT_SECRET` is mandatory: the Node gateway refuses to boot without it.
    pub fn from_lookup<F>(lookup: F, cwd: &Path) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let jwt_secret = lookup(ENV_JWT_SECRET)
            .filter(|value| !value.is_empty())
            .ok_or(ConfigError::MissingJwtSecret)?;

        let port = match lookup(ENV_PORT) {
            Some(raw) => raw.parse::<u16>().map_err(|_| ConfigError::InvalidValue {
                name: ENV_PORT,
                value: raw,
            })?,
            None => DEFAULT_PORT,
        };
        let host = lookup(ENV_HOST).unwrap_or_else(|| DEFAULT_HOST.to_owned());
        let ip = IpAddr::from_str(&host).map_err(|_| ConfigError::InvalidValue {
            name: ENV_HOST,
            value: host.clone(),
        })?;

        let agent_raw =
            lookup(ENV_AGENT_SERVICE_URL).unwrap_or_else(|| DEFAULT_AGENT_SERVICE_URL.to_owned());
        let auth_raw =
            lookup(ENV_AUTH_SERVICE_URL).unwrap_or_else(|| DEFAULT_AUTH_SERVICE_URL.to_owned());

        let web_dist = resolve_web_dist(lookup(ENV_WEB_DIST).as_deref(), cwd);

        let body_limit_bytes = match lookup(ENV_BODY_LIMIT_BYTES) {
            Some(raw) => {
                let parsed = raw
                    .parse::<usize>()
                    .map_err(|_| ConfigError::InvalidValue {
                        name: ENV_BODY_LIMIT_BYTES,
                        value: raw.clone(),
                    })?;
                if parsed == 0 {
                    return Err(ConfigError::InvalidValue {
                        name: ENV_BODY_LIMIT_BYTES,
                        value: raw,
                    });
                }
                parsed
            }
            None => DEFAULT_BODY_LIMIT_BYTES,
        };

        let cors_permissive = match lookup(ENV_CORS_PERMISSIVE) {
            Some(raw) => parse_bool(ENV_CORS_PERMISSIVE, &raw)?,
            None => DEFAULT_CORS_PERMISSIVE,
        };

        let ws_handshake_timeout = match lookup(ENV_WS_HANDSHAKE_TIMEOUT_MS) {
            Some(raw) => {
                let millis = raw.parse::<u64>().map_err(|_| ConfigError::InvalidValue {
                    name: ENV_WS_HANDSHAKE_TIMEOUT_MS,
                    value: raw.clone(),
                })?;
                if millis == 0 {
                    return Err(ConfigError::InvalidValue {
                        name: ENV_WS_HANDSHAKE_TIMEOUT_MS,
                        value: raw,
                    });
                }
                Duration::from_millis(millis)
            }
            None => DEFAULT_WS_HANDSHAKE_TIMEOUT,
        };

        Ok(Self {
            bind: SocketAddr::new(ip, port),
            agent_service_url: Upstream::parse(ENV_AGENT_SERVICE_URL, &agent_raw)?,
            auth_service_url: Upstream::parse(ENV_AUTH_SERVICE_URL, &auth_raw)?,
            jwt_secret,
            web_dist,
            body_limit_bytes,
            cors_permissive,
            ws_handshake_timeout,
        })
    }
}

fn parse_bool(name: &'static str, raw: &str) -> Result<bool, ConfigError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Ok(true),
        "0" | "false" | "no" | "off" => Ok(false),
        _ => Err(ConfigError::InvalidValue {
            name,
            value: raw.to_owned(),
        }),
    }
}

/// Port of `shared/resolve-web-dist.ts`.
///
/// When `WEB_DIST` is set it wins (absolute or relative to `cwd`); otherwise
/// the Node default `<cwd>/../../web/dist` is used. A directory without
/// `index.html` resolves to `None`, meaning "serve API only".
pub fn resolve_web_dist(web_dist: Option<&str>, cwd: &Path) -> Option<PathBuf> {
    let raw = web_dist.unwrap_or("").trim();
    let candidate = if raw.is_empty() {
        cwd.join("../../web/dist")
    } else {
        let path = Path::new(raw);
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            cwd.join(path)
        }
    };
    candidate.join("index.html").is_file().then_some(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup_from(entries: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let owned: Vec<(String, String)> = entries
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        move |name| {
            owned
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        }
    }

    #[test]
    fn requires_jwt_secret_like_node() {
        let err = GatewayConfig::from_lookup(|_| None, Path::new("/repo/services/gateway"))
            .expect_err("missing secret must fail");
        assert_eq!(err, ConfigError::MissingJwtSecret);
    }

    #[test]
    fn defaults_match_node_gateway() {
        let cfg = GatewayConfig::from_lookup(
            lookup_from(&[(ENV_JWT_SECRET, "s3cret")]),
            Path::new("/repo/services/gateway"),
        )
        .expect("config");
        assert_eq!(cfg.bind.ip().to_string(), DEFAULT_HOST);
        assert_eq!(cfg.bind.port(), DEFAULT_PORT);
        assert_eq!(
            cfg.agent_service_url,
            Upstream::parse("x", DEFAULT_AGENT_SERVICE_URL).unwrap()
        );
        assert_eq!(
            cfg.auth_service_url,
            Upstream::parse("x", DEFAULT_AUTH_SERVICE_URL).unwrap()
        );
        assert_eq!(cfg.body_limit_bytes, 55 * 1024 * 1024);
        assert!(cfg.cors_permissive);
        assert_eq!(cfg.ws_handshake_timeout, DEFAULT_WS_HANDSHAKE_TIMEOUT);
        assert!(cfg.web_dist.is_none());
    }

    #[test]
    fn rejects_https_upstreams_explicitly() {
        let err = Upstream::parse("AGENT_SERVICE_URL", "https://agent.example")
            .expect_err("https is not part of the skeleton");
        assert!(matches!(err, ConfigError::UnsupportedScheme { .. }));
    }

    #[test]
    fn joins_base_path_and_query() {
        let upstream = Upstream::parse("x", "http://127.0.0.1:3001/prefix/").unwrap();
        let uri = upstream.request_uri("/sessions?x=1").unwrap();
        assert_eq!(uri.to_string(), "http://127.0.0.1:3001/prefix/sessions?x=1");
    }

    #[test]
    fn resolves_web_dist_like_node() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(resolve_web_dist(Some("/missing"), dir.path()), None);
        std::fs::write(dir.path().join("index.html"), "spa").unwrap();
        assert_eq!(
            resolve_web_dist(Some(dir.path().to_str().unwrap()), dir.path()),
            Some(dir.path().to_path_buf())
        );
    }
}
