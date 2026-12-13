//! `"User"` repository in the runtime-resolved auth schema.
//!
//! The relation is Prisma's `User` model: a text CUID primary key, a unique
//! email, nullable OAuth/password/refresh fields, and `TIMESTAMP(3)`
//! timestamps. `updatedAt` is `NOT NULL` with no database default, so every
//! write supplies it explicitly (including a refresh-token rotation, which
//! Prisma's `@updatedAt` used to bump automatically).
//!
//! The schema is never hardcoded: construct with [`AuthUserRepository::connect`]
//! to resolve `DATABASE_URL` → `current_schema()` → `to_regclass`, or with
//! [`AuthUserRepository::new`] when the effective schema is already known.

use chrono::NaiveDateTime;
use sqlx::PgPool;

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;
use crate::ids;
use crate::schema;

const COLUMNS: &str = r#""id", "email", "passwordHash", "provider", "providerId", "refreshTokenHash", "createdAt", "updatedAt""#;

/// A row from the auth `"User"` relation.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct UserRecord {
    pub id: String,
    pub email: String,
    #[sqlx(rename = "passwordHash")]
    pub password_hash: Option<String>,
    pub provider: Option<String>,
    #[sqlx(rename = "providerId")]
    pub provider_id: Option<String>,
    #[sqlx(rename = "refreshTokenHash")]
    pub refresh_token_hash: Option<String>,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Fields accepted by [`AuthUserRepository::create`]. The id is generated the
/// way Prisma's `cuid()` default would; the caller never supplies one.
#[derive(Debug, Clone, Default)]
pub struct CreateUserInput {
    pub email: String,
    pub password_hash: Option<String>,
    pub provider: Option<String>,
    pub provider_id: Option<String>,
}

impl CreateUserInput {
    /// Local-account user: email plus bcrypt hash, `provider = "local"`.
    pub fn local(email: impl Into<String>, password_hash: impl Into<String>) -> Self {
        Self {
            email: email.into(),
            password_hash: Some(password_hash.into()),
            provider: Some("local".to_owned()),
            provider_id: None,
        }
    }
}

/// Repository for the auth `"User"` relation.
#[derive(Clone)]
pub struct AuthUserRepository {
    db: Db,
    auth_schema: String,
}

impl AuthUserRepository {
    /// Build a repository for an already-known effective schema.
    pub fn new(db: Db, auth_schema: impl Into<String>) -> Result<Self, DbError> {
        let auth_schema = auth_schema.into();
        schema::validate_identifier(&auth_schema)?;
        Ok(Self { db, auth_schema })
    }

    /// Resolve the effective auth schema and build the repository.
    pub async fn connect(db: Db) -> Result<Self, DbError> {
        let auth_schema = db.resolve_auth_schema().await?;
        Self::new(db, auth_schema)
    }

    /// The resolved auth schema (for diagnostics; never a credential).
    pub fn auth_schema(&self) -> &str {
        &self.auth_schema
    }

    /// The pool behind this repository.
    pub fn pool(&self) -> &PgPool {
        self.db.pool()
    }

    fn table(&self) -> String {
        schema::quote_relation(&self.auth_schema, schema::AUTH_USER_TABLE)
            .expect("constructor validated the schema and the table name is a constant")
    }

    fn select_sql(&self) -> String {
        format!(
            "SELECT {COLUMNS} FROM {} WHERE \"email\" = $1",
            self.table()
        )
    }

    fn select_by_id_sql(&self) -> String {
        format!("SELECT {COLUMNS} FROM {} WHERE \"id\" = $1", self.table())
    }

    /// Find by unique email.
    pub async fn find_by_email(&self, email: &str) -> Result<Option<UserRecord>, DbError> {
        let sql = self.select_sql();
        let row = sqlx::query_as::<_, UserRecord>(&sql)
            .bind(email)
            .fetch_optional(self.pool())
            .await?;
        Ok(row)
    }

    /// Find by primary key.
    pub async fn find_by_id(&self, id: &str) -> Result<Option<UserRecord>, DbError> {
        let sql = self.select_by_id_sql();
        let row = sqlx::query_as::<_, UserRecord>(&sql)
            .bind(id)
            .fetch_optional(self.pool())
            .await?;
        Ok(row)
    }

    /// Insert a new user. Prisma's `cuid()` default and both timestamps are
    /// applied by this method; a duplicate email surfaces as SQLSTATE 23505.
    pub async fn create(&self, input: CreateUserInput) -> Result<UserRecord, DbError> {
        let id = ids::cuid();
        let now = datetime::now_utc();
        let sql = insert_sql(&self.table());
        let row = sqlx::query_as::<_, UserRecord>(&sql)
            .bind(&id)
            .bind(&input.email)
            .bind(input.password_hash.as_deref())
            .bind(input.provider.as_deref())
            .bind(input.provider_id.as_deref())
            .bind(now)
            .bind(now)
            .fetch_one(self.pool())
            .await?;
        Ok(row)
    }

    /// Rotate/clear the refresh-token hash and bump `updatedAt`.
    ///
    /// Returns `false` when the user no longer exists, matching Prisma's
    /// `update` on a missing row (Node surfaces the P2025 error; callers that
    /// want an error can turn `false` into one).
    pub async fn update_refresh_token_hash(
        &self,
        id: &str,
        hash: Option<&str>,
    ) -> Result<bool, DbError> {
        let sql = update_refresh_sql(&self.table());
        let result = sqlx::query(&sql)
            .bind(id)
            .bind(hash)
            .bind(datetime::now_utc())
            .execute(self.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }
}

fn insert_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"email\", \"passwordHash\", \"provider\", \"providerId\", \
          \"refreshTokenHash\", \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, NULL, $6, $7) \
         RETURNING {COLUMNS}"
    )
}

fn update_refresh_sql(table: &str) -> String {
    format!("UPDATE {table} SET \"refreshTokenHash\" = $2, \"updatedAt\" = $3 WHERE \"id\" = $1")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inserts_supply_not_null_updated_at_and_created_at() {
        let sql = insert_sql("\"auth\".\"User\"");
        assert!(sql.contains("\"updatedAt\""));
        assert!(sql.contains("\"createdAt\""));
        assert!(sql.contains("RETURNING"));
    }

    #[test]
    fn refresh_rotation_supplies_updated_at() {
        let sql = update_refresh_sql("\"public\".\"User\"");
        assert!(sql.contains("\"refreshTokenHash\" = $2"));
        assert!(sql.contains("\"updatedAt\" = $3"));
        assert!(sql.contains("\"public\".\"User\""));
    }
}
