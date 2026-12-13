//! `PgPool` wrapper: URL hygiene, schema accessors, and transaction helper.
//!
//! The wrapper keeps two facts next to the pool:
//! - the resolved `waw` schema name (fixed to `"waw"` in production, overridable
//!   only through [`Db::from_pool`] so isolated test schemas can be used);
//! - the auth schema requested by `DATABASE_URL` (`?schema=...`), kept lazy so
//!   services that never touch `"User"` do not require that relation to exist.
//!
//! Repositories borrow a clone of [`Db`]; cloning is cheap (`PgPool` is an
//! `Arc` handle).

use std::future::Future;
use std::pin::Pin;
use std::time::Duration;

use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, Postgres};
use sqlx::Transaction;

use crate::error::DbError;
use crate::schema::{self, WAW_SCHEMA};

/// Boxed transaction future produced by [`Db::with_transaction`] closures.
pub type TxFuture<'a, T> = Pin<Box<dyn Future<Output = Result<T, DbError>> + Send + 'a>>;

/// Pool options used by [`Db::connect`] / [`Db::connect_with`].
#[derive(Debug, Clone)]
pub struct DbOptions {
    /// Maximum number of pooled connections.
    pub max_connections: u32,
    /// Time to wait for a free connection before failing.
    pub acquire_timeout: Duration,
}

impl Default for DbOptions {
    fn default() -> Self {
        Self {
            max_connections: 10,
            acquire_timeout: Duration::from_secs(30),
        }
    }
}

/// A PostgreSQL pool plus the schema names this process talks to.
#[derive(Debug, Clone)]
pub struct Db {
    pool: PgPool,
    waw_schema: String,
    requested_auth_schema: Option<String>,
}

impl Db {
    /// Connect with default pool options.
    ///
    /// The Prisma-only `?schema=` query parameter is stripped before sqlx sees
    /// the URL; it is retained as the requested auth schema for
    /// [`Db::resolve_auth_schema`]. Connection failures never echo the URL.
    pub async fn connect(database_url: &str) -> Result<Self, DbError> {
        Self::connect_with(database_url, DbOptions::default()).await
    }

    /// Connect with explicit pool options.
    pub async fn connect_with(database_url: &str, options: DbOptions) -> Result<Self, DbError> {
        let parts = schema::split_prisma_url(database_url)?;
        if let Some(requested) = &parts.schema {
            schema::validate_identifier(requested)?;
        }
        let connect_options: PgConnectOptions = parts
            .connection_url
            .parse()
            .map_err(|_| DbError::Config("database URL could not be parsed".to_owned()))?;
        let pool = PgPoolOptions::new()
            .max_connections(options.max_connections)
            .acquire_timeout(options.acquire_timeout)
            .connect_with(connect_options)
            .await?;
        Self::from_pool(pool, WAW_SCHEMA, parts.schema)
    }

    /// Build a wrapper around an existing pool.
    ///
    /// `waw_schema` is `"waw"` in production. Integration tests pass a unique
    /// isolated schema here; the value is validated before any SQL is built.
    pub fn from_pool(
        pool: PgPool,
        waw_schema: impl Into<String>,
        requested_auth_schema: Option<String>,
    ) -> Result<Self, DbError> {
        let waw_schema = waw_schema.into();
        schema::validate_identifier(&waw_schema)?;
        if let Some(requested) = &requested_auth_schema {
            schema::validate_identifier(requested)?;
        }
        Ok(Self {
            pool,
            waw_schema,
            requested_auth_schema,
        })
    }

    /// The underlying pool.
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    /// The `waw` schema name used by the `waw_*` repositories.
    pub fn waw_schema(&self) -> &str {
        &self.waw_schema
    }

    /// The `?schema=` value from `DATABASE_URL`, if one was supplied.
    pub fn requested_auth_schema(&self) -> Option<&str> {
        self.requested_auth_schema.as_deref()
    }

    /// Fully-qualified, quoted `"<waw>"."<table>"` for a crate-local table
    /// constant. Schema was validated in the constructor; callers only pass
    /// hardcoded table names.
    pub fn waw_table(&self, table: &str) -> String {
        debug_assert!(schema::validate_identifier(table).is_ok());
        format!("\"{}\".\"{table}\"", self.waw_schema)
    }

    /// Resolve the effective auth `User` schema at runtime.
    pub async fn resolve_auth_schema(&self) -> Result<String, DbError> {
        schema::resolve_auth_schema(&self.pool, self.requested_auth_schema.as_deref()).await
    }

    /// `SELECT current_schema()` for logging/diagnostics (no credentials).
    pub async fn current_schema(&self) -> Result<Option<String>, DbError> {
        schema::query_current_schema(&self.pool).await
    }

    /// Assert that all 14 `waw_*` relations exist in the configured schema.
    pub async fn assert_waw_schema(&self) -> Result<(), DbError> {
        let missing = schema::missing_waw_tables(&self.pool, &self.waw_schema).await?;
        if missing.is_empty() {
            Ok(())
        } else {
            Err(DbError::WawSchemaMissing {
                schema: self.waw_schema.clone(),
                missing,
            })
        }
    }

    /// Begin a transaction borrowed from the pool.
    pub async fn begin(&self) -> Result<Transaction<'static, Postgres>, DbError> {
        Ok(self.pool.begin().await?)
    }

    /// Run `work` inside a transaction, committing only on `Ok`.
    ///
    /// The closure receives a mutable transaction reference; pass `&mut **tx`
    /// to sqlx query builders (sqlx 0.8 implements `Executor` for the inner
    /// connection, not for `Transaction` itself). Dropping `tx` without commit
    /// queues a rollback in sqlx.
    pub async fn with_transaction<F, T>(&self, work: F) -> Result<T, DbError>
    where
        F: for<'a> FnOnce(&'a mut Transaction<'static, Postgres>) -> TxFuture<'a, T>,
    {
        let mut tx = self.begin().await?;
        let output = work(&mut tx).await?;
        tx.commit().await?;
        Ok(output)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lazy_pool() -> PgPool {
        PgPoolOptions::new()
            .connect_lazy("postgres://user:pass@127.0.0.1:1/db")
            .expect("lazy pool parses without connecting")
    }

    #[tokio::test]
    async fn rejects_invalid_waw_schema() {
        let error = Db::from_pool(lazy_pool(), "bad-name", None).expect_err("invalid schema");
        assert!(matches!(error, DbError::InvalidIdentifier(_)));
    }

    #[tokio::test]
    async fn rejects_invalid_requested_auth_schema() {
        let error = Db::from_pool(lazy_pool(), "waw", Some("bad schema".to_owned()))
            .expect_err("invalid schema");
        assert!(matches!(error, DbError::InvalidIdentifier(_)));
    }

    #[tokio::test]
    async fn exposes_schema_accessors_and_quoted_tables() {
        let db =
            Db::from_pool(lazy_pool(), "waw_test", Some("auth_test".to_owned())).expect("valid");
        assert_eq!(db.waw_schema(), "waw_test");
        assert_eq!(db.requested_auth_schema(), Some("auth_test"));
        assert_eq!(
            db.waw_table("waw_sessions"),
            "\"waw_test\".\"waw_sessions\""
        );
    }

    #[test]
    fn defaults_use_ten_connections_and_thirty_seconds() {
        let options = DbOptions::default();
        assert_eq!(options.max_connections, 10);
        assert_eq!(options.acquire_timeout, Duration::from_secs(30));
    }
}
