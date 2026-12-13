//! Environment-only configuration for the auth service.
//!
//! Mirrors `services/auth-service/src/config/config.ts`:
//!
//! - `PORT` (default `3002`), `JWT_SECRET` (required),
//! - `JWT_ACCESS_TTL` (default `15m`), `JWT_REFRESH_TTL` (default `7d`),
//! - `DATABASE_URL`, or the `POSTGRES_*` fallback with `schema=auth`,
//! - OAuth provider presence from `OAUTH_<PROVIDER>_CLIENT_ID`.
//!
//! Deviations (documented in the crate root): `.env` files are **not**
//! auto-loaded — values come exclusively from the process environment — and
//! TTL strings are parsed at startup so a bad value fails fast instead of on
//! the first sign. Secrets are redacted from `Debug`.

use std::fmt;

use thiserror::Error;

use crate::jwt::{parse_ttl_seconds, DEFAULT_ACCESS_TTL, DEFAULT_REFRESH_TTL};

/// Node default port (`PORT ?? 3002`).
pub const DEFAULT_PORT: u16 = 3002;

/// `DATABASE_URL` when the environment does not provide one.
pub const ENV_DATABASE_URL: &str = "DATABASE_URL";
/// Shared JWT signing secret (required).
pub const ENV_JWT_SECRET: &str = "JWT_SECRET";
/// Listen port.
pub const ENV_PORT: &str = "PORT";
/// Access-token TTL string.
pub const ENV_ACCESS_TTL: &str = "JWT_ACCESS_TTL";
/// Refresh-token TTL string.
pub const ENV_REFRESH_TTL: &str = "JWT_REFRESH_TTL";
/// Fallback database fields, identical to Node's `resolveDatabaseUrl`.
pub const ENV_POSTGRES_USER: &str = "POSTGRES_USER";
pub const ENV_POSTGRES_PASSWORD: &str = "POSTGRES_PASSWORD";
pub const ENV_POSTGRES_HOST: &str = "POSTGRES_HOST";
pub const ENV_POSTGRES_PORT: &str = "POSTGRES_PORT";
pub const ENV_POSTGRES_DB: &str = "POSTGRES_DB";
pub const ENV_POSTGRES_SCHEMA: &str = "POSTGRES_SCHEMA";
/// OAuth client-id variables whose presence enables a provider.
pub const ENV_OAUTH_GITHUB_CLIENT_ID: &str = "OAUTH_GITHUB_CLIENT_ID";
pub const ENV_OAUTH_GOOGLE_CLIENT_ID: &str = "OAUTH_GOOGLE_CLIENT_ID";

const DEFAULT_POSTGRES_USER: &str = "agent_workspace";
const DEFAULT_POSTGRES_PASSWORD: &str = "change-me";
const DEFAULT_POSTGRES_HOST: &str = "localhost";
const DEFAULT_POSTGRES_PORT: &str = "5432";
const DEFAULT_POSTGRES_DB: &str = "agent_workspace";
const DEFAULT_POSTGRES_SCHEMA: &str = "auth";

/// Configuration failures. Messages never include the secret or database URL.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum ConfigError {
    /// `JWT_SECRET` is unset or empty, exactly like Node.
    #[error("JWT_SECRET is required (see .env.example)")]
    MissingJwtSecret,
    /// `PORT` is not a valid TCP port.
    #[error("PORT is invalid: {0}")]
    InvalidPort(String),
    /// `JWT_ACCESS_TTL` / `JWT_REFRESH_TTL` is not a `ms`-style timespan.
    #[error("{name} is not a valid timespan: {value}")]
    InvalidTtl { name: &'static str, value: String },
}

/// Resolved auth-service configuration.
#[derive(Clone)]
pub struct AuthConfig {
    pub port: u16,
    /// Shared HS256 secret. Never logged or serialized.
    pub jwt_secret: String,
    /// `JWT_ACCESS_TTL` parsed to seconds.
    pub access_ttl_seconds: i64,
    /// `JWT_REFRESH_TTL` parsed to seconds.
    pub refresh_ttl_seconds: i64,
    /// PostgreSQL URL including the Prisma `?schema=` parameter.
    pub database_url: String,
    /// Providers with a configured client id, in Node's order.
    pub oauth_providers: Vec<String>,
}

impl fmt::Debug for AuthConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthConfig")
            .field("port", &self.port)
            .field("jwt_secret", &"<redacted>")
            .field("access_ttl_seconds", &self.access_ttl_seconds)
            .field("refresh_ttl_seconds", &self.refresh_ttl_seconds)
            .field("database_url", &"<redacted>")
            .field("oauth_providers", &self.oauth_providers)
            .finish()
    }
}

impl AuthConfig {
    /// Load from the process environment (the only configuration source).
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Load from an injectable environment lookup (used by tests).
    pub fn from_lookup<F>(lookup: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let jwt_secret = lookup(ENV_JWT_SECRET)
            .filter(|value| !value.is_empty())
            .ok_or(ConfigError::MissingJwtSecret)?;

        let port = match lookup(ENV_PORT) {
            Some(raw) => raw
                .parse::<u16>()
                .map_err(|_| ConfigError::InvalidPort(raw))?,
            None => DEFAULT_PORT,
        };

        let access_ttl_raw =
            lookup(ENV_ACCESS_TTL).unwrap_or_else(|| DEFAULT_ACCESS_TTL.to_owned());
        let access_ttl_seconds =
            parse_ttl_seconds(&access_ttl_raw).map_err(|_| ConfigError::InvalidTtl {
                name: ENV_ACCESS_TTL,
                value: access_ttl_raw.clone(),
            })?;

        let refresh_ttl_raw =
            lookup(ENV_REFRESH_TTL).unwrap_or_else(|| DEFAULT_REFRESH_TTL.to_owned());
        let refresh_ttl_seconds =
            parse_ttl_seconds(&refresh_ttl_raw).map_err(|_| ConfigError::InvalidTtl {
                name: ENV_REFRESH_TTL,
                value: refresh_ttl_raw,
            })?;

        Ok(Self {
            port,
            jwt_secret,
            access_ttl_seconds,
            refresh_ttl_seconds,
            database_url: resolve_database_url(&lookup),
            oauth_providers: resolve_oauth_providers(&lookup),
        })
    }
}

/// `DATABASE_URL` wins when non-blank; otherwise join `POSTGRES_*`.
///
/// The default schema is `auth`, not `public`, so the fallback cannot silently
/// point at the wrong relation (the Node config calls this out explicitly).
pub fn resolve_database_url<F>(lookup: &F) -> String
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(url) = lookup(ENV_DATABASE_URL) {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    let user = lookup(ENV_POSTGRES_USER).unwrap_or_else(|| DEFAULT_POSTGRES_USER.to_owned());
    let password =
        lookup(ENV_POSTGRES_PASSWORD).unwrap_or_else(|| DEFAULT_POSTGRES_PASSWORD.to_owned());
    let host = lookup(ENV_POSTGRES_HOST).unwrap_or_else(|| DEFAULT_POSTGRES_HOST.to_owned());
    let port = lookup(ENV_POSTGRES_PORT).unwrap_or_else(|| DEFAULT_POSTGRES_PORT.to_owned());
    let db = lookup(ENV_POSTGRES_DB).unwrap_or_else(|| DEFAULT_POSTGRES_DB.to_owned());
    let schema = lookup(ENV_POSTGRES_SCHEMA).unwrap_or_else(|| DEFAULT_POSTGRES_SCHEMA.to_owned());
    format!("postgresql://{user}:{password}@{host}:{port}/{db}?schema={schema}")
}

fn resolve_oauth_providers<F>(lookup: &F) -> Vec<String>
where
    F: Fn(&str) -> Option<String>,
{
    [
        ("github", ENV_OAUTH_GITHUB_CLIENT_ID),
        ("google", ENV_OAUTH_GOOGLE_CLIENT_ID),
    ]
    .into_iter()
    .filter(|(_, env)| lookup(env).is_some_and(|value| !value.is_empty()))
    .map(|(provider, _)| provider.to_owned())
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lookup_from(entries: Vec<(&'static str, &'static str)>) -> impl Fn(&str) -> Option<String> {
        move |name| {
            entries
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    #[test]
    fn requires_a_non_empty_jwt_secret() {
        assert_eq!(
            AuthConfig::from_lookup(|_| None).expect_err("missing secret"),
            ConfigError::MissingJwtSecret
        );
        assert_eq!(
            AuthConfig::from_lookup(lookup_from(vec![(ENV_JWT_SECRET, "")]))
                .expect_err("empty secret"),
            ConfigError::MissingJwtSecret
        );
    }

    #[test]
    fn defaults_match_node() {
        let config =
            AuthConfig::from_lookup(lookup_from(vec![(ENV_JWT_SECRET, "s3cret")])).expect("config");
        assert_eq!(config.port, 3002);
        assert_eq!(config.access_ttl_seconds, 900);
        assert_eq!(config.refresh_ttl_seconds, 604_800);
        assert!(config.oauth_providers.is_empty());
        assert_eq!(
            config.database_url,
            "postgresql://agent_workspace:change-me@localhost:5432/agent_workspace?schema=auth"
        );
    }

    #[test]
    fn database_url_wins_over_postgres_fallback() {
        let config = AuthConfig::from_lookup(lookup_from(vec![
            (ENV_JWT_SECRET, "s3cret"),
            (ENV_DATABASE_URL, "postgresql://x:y@h:1/db?schema=custom"),
            (ENV_POSTGRES_USER, "ignored"),
        ]))
        .expect("config");
        assert_eq!(config.database_url, "postgresql://x:y@h:1/db?schema=custom");
    }

    #[test]
    fn blank_database_url_falls_back() {
        let config = AuthConfig::from_lookup(lookup_from(vec![
            (ENV_JWT_SECRET, "s3cret"),
            (ENV_DATABASE_URL, "   "),
            (ENV_POSTGRES_USER, "u"),
            (ENV_POSTGRES_PASSWORD, "p"),
            (ENV_POSTGRES_HOST, "db.local"),
            (ENV_POSTGRES_PORT, "6543"),
            (ENV_POSTGRES_DB, "waw"),
            (ENV_POSTGRES_SCHEMA, "custom"),
        ]))
        .expect("config");
        assert_eq!(
            config.database_url,
            "postgresql://u:p@db.local:6543/waw?schema=custom"
        );
    }

    #[test]
    fn oauth_providers_follow_client_id_presence() {
        let config = AuthConfig::from_lookup(lookup_from(vec![
            (ENV_JWT_SECRET, "s3cret"),
            (ENV_OAUTH_GITHUB_CLIENT_ID, "gh"),
            (ENV_OAUTH_GOOGLE_CLIENT_ID, ""),
        ]))
        .expect("config");
        assert_eq!(config.oauth_providers, vec!["github".to_owned()]);
    }

    #[test]
    fn rejects_invalid_port_and_ttl_at_startup() {
        assert_eq!(
            AuthConfig::from_lookup(lookup_from(vec![
                (ENV_JWT_SECRET, "s3cret"),
                (ENV_PORT, "not-a-port"),
            ]))
            .expect_err("bad port"),
            ConfigError::InvalidPort("not-a-port".to_owned())
        );
        assert_eq!(
            AuthConfig::from_lookup(lookup_from(vec![
                (ENV_JWT_SECRET, "s3cret"),
                (ENV_ACCESS_TTL, "forever"),
            ]))
            .expect_err("bad ttl"),
            ConfigError::InvalidTtl {
                name: ENV_ACCESS_TTL,
                value: "forever".to_owned(),
            }
        );
    }

    #[test]
    fn debug_redacts_secrets() {
        let config = AuthConfig::from_lookup(lookup_from(vec![
            (ENV_JWT_SECRET, "super-secret-value"),
            (
                ENV_DATABASE_URL,
                "postgresql://u:db-password@h/db?schema=auth",
            ),
        ]))
        .expect("config");
        let debug = format!("{config:?}");
        assert!(!debug.contains("super-secret-value"));
        assert!(!debug.contains("db-password"));
        assert!(debug.contains("<redacted>"));
    }
}
