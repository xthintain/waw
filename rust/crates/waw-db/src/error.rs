//! Error surface for the database layer.
//!
//! Errors never carry the connection URL (and therefore never a password).
//! Server-side SQLSTATE codes are exposed through helpers so callers can map
//! unique violations to the same responses the Node services return.

/// Errors produced by [`crate::Db`] and the repositories.
#[derive(Debug, thiserror::Error)]
pub enum DbError {
    /// Any sqlx error: connection, protocol, or a server error.
    #[error("database error: {0}")]
    Sqlx(#[from] sqlx::Error),

    /// Configuration rejected before connecting. Messages never include the
    /// database URL or credentials.
    #[error("invalid database configuration: {0}")]
    Config(String),

    /// The requested auth schema has no `"User"` relation.
    #[error("auth schema {schema:?} has no relation \"User\"")]
    AuthSchemaMissing { schema: String },

    /// The auth schema could not be resolved from the URL, `current_schema()`,
    /// the search path, or a unique relation lookup.
    #[error("could not resolve the auth schema: {0}")]
    AuthSchemaUnresolved(String),

    /// The fixed `waw` schema is missing one or more of its 14 tables.
    #[error("waw schema {schema:?} is missing tables: {missing:?}")]
    WawSchemaMissing {
        schema: String,
        missing: Vec<&'static str>,
    },

    /// A schema or table name is not a plain PostgreSQL identifier and cannot
    /// be safely quoted by this crate.
    #[error("invalid PostgreSQL identifier: {0:?}")]
    InvalidIdentifier(String),

    /// The query string of the database URL contains broken percent-encoding.
    #[error("invalid percent-encoding in the database URL query string")]
    InvalidUrlEncoding,
}

impl DbError {
    /// SQLSTATE `23505` (unique_violation).
    pub fn is_unique_violation(&self) -> bool {
        self.sqlstate().as_deref() == Some("23505")
    }

    /// SQLSTATE `23503` (foreign_key_violation).
    pub fn is_foreign_key_violation(&self) -> bool {
        self.sqlstate().as_deref() == Some("23503")
    }

    /// SQLSTATE `42P01` (undefined_table).
    pub fn is_undefined_table(&self) -> bool {
        self.sqlstate().as_deref() == Some("42P01")
    }

    /// SQLSTATE `42703` (undefined_column).
    pub fn is_undefined_column(&self) -> bool {
        self.sqlstate().as_deref() == Some("42703")
    }

    /// The violated constraint name, when the server reported one.
    pub fn constraint(&self) -> Option<&str> {
        match self {
            DbError::Sqlx(sqlx::Error::Database(db)) => db.constraint(),
            _ => None,
        }
    }

    /// The SQLSTATE code, when the server reported one.
    pub fn sqlstate(&self) -> Option<String> {
        match self {
            DbError::Sqlx(sqlx::Error::Database(db)) => db.code().map(|code| code.into_owned()),
            _ => None,
        }
    }
}

/// Convenience alias used by repository methods.
pub type DbResult<T> = Result<T, DbError>;
