//! Process configuration, read from the environment only.

use std::path::PathBuf;

use thiserror::Error;

const DEFAULT_PORT: u16 = 3001;
const DEFAULT_BIND: &str = "0.0.0.0";
const DEFAULT_CATALOG: &str = "docx/fixtures/contracts/agent-service-tools.json";

/// Startup configuration. Secrets are never serialized or logged.
#[derive(Clone)]
pub struct AgentServiceConfig {
    pub port: u16,
    pub bind: String,
    pub jwt_secret: String,
    pub database_url: String,
    pub tool_catalog_path: PathBuf,
}

impl std::fmt::Debug for AgentServiceConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AgentServiceConfig")
            .field("port", &self.port)
            .field("bind", &self.bind)
            .field("jwt_secret", &"<redacted>")
            .field("database_url", &"<redacted>")
            .field("tool_catalog_path", &self.tool_catalog_path)
            .finish()
    }
}

/// Configuration failures abort startup.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("JWT_SECRET is required")]
    MissingJwtSecret,
    #[error("DATABASE_URL is required")]
    MissingDatabaseUrl,
    #[error("PORT must be a valid u16")]
    InvalidPort,
}

impl AgentServiceConfig {
    /// Read `PORT` (Node default 3001), `JWT_SECRET`, `DATABASE_URL` and the
    /// optional catalogue path from the process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    /// Testable lookup seam; never reads disk.
    pub fn from_lookup(
        mut lookup: impl FnMut(&str) -> Option<String>,
    ) -> Result<Self, ConfigError> {
        let port = lookup("PORT")
            .or_else(|| lookup("AGENT_SERVICE_PORT"))
            .filter(|value| !value.is_empty())
            .map(|value| value.parse::<u16>().map_err(|_| ConfigError::InvalidPort))
            .transpose()?
            .unwrap_or(DEFAULT_PORT);
        let bind = lookup("BIND")
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| DEFAULT_BIND.to_owned());
        let jwt_secret = lookup("JWT_SECRET")
            .filter(|value| !value.is_empty())
            .ok_or(ConfigError::MissingJwtSecret)?;
        let database_url = lookup("DATABASE_URL")
            .filter(|value| !value.is_empty())
            .ok_or(ConfigError::MissingDatabaseUrl)?;
        let tool_catalog_path = lookup("WAW_TOOL_CATALOG")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(DEFAULT_CATALOG));
        Ok(Self {
            port,
            bind,
            jwt_secret,
            database_url,
            tool_catalog_path,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(values: &[(&str, &str)]) -> Result<AgentServiceConfig, ConfigError> {
        let values: std::collections::HashMap<_, _> = values
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect();
        AgentServiceConfig::from_lookup(|key| values.get(key).cloned())
    }

    #[test]
    fn defaults_match_node() {
        let config = config(&[
            ("JWT_SECRET", "secret"),
            ("DATABASE_URL", "postgresql://localhost/waw"),
        ])
        .expect("config");
        assert_eq!(config.port, 3001);
        assert_eq!(config.bind, "0.0.0.0");
        assert_eq!(
            config.tool_catalog_path,
            PathBuf::from("docx/fixtures/contracts/agent-service-tools.json")
        );
    }

    #[test]
    fn requires_secrets() {
        assert_eq!(config(&[]).err(), Some(ConfigError::MissingJwtSecret));
        assert_eq!(
            config(&[("JWT_SECRET", "secret")]).err(),
            Some(ConfigError::MissingDatabaseUrl)
        );
    }
}
