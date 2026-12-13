//! E2B sandbox connection history (`waw.waw_e2b_sandbox_history`).
//!
//! Mirrors `E2bSandboxHistoryStore`'s Prisma half:
//! - `id` is a Prisma `uuid()` and `createdAt` uses the column default;
//! - `updatedAt` is written explicitly on every insert/update;
//! - `record` matches an existing row by `sandboxId` when present, and/or by
//!   the exact `(apiUrl, sandboxUrl)` pair (SQL `IS NOT DISTINCT FROM`, so
//!   NULLs compare equal, matching Prisma's `null` filter);
//! - updates never touch `name`, and only write fields that were provided
//!   (Prisma treats `undefined` as "leave unchanged");
//! - list ordering is `updatedAt DESC` with a limit (Node defaults to 50).
//!
//! `apiKey` is stored as-is; masking stays a presentation concern.

use chrono::NaiveDateTime;

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;
use crate::ids;

const TABLE: &str = "waw_e2b_sandbox_history";

const COLUMNS: &str = r#""id", "name", "apiUrl", "sandboxUrl", "apiKey", "domain", "template", "debug", "sandboxId", "createdAt", "updatedAt""#;

/// A row from `waw.waw_e2b_sandbox_history`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct E2bSandboxRow {
    pub id: String,
    pub name: Option<String>,
    #[sqlx(rename = "apiUrl")]
    pub api_url: Option<String>,
    #[sqlx(rename = "sandboxUrl")]
    pub sandbox_url: Option<String>,
    #[sqlx(rename = "apiKey")]
    pub api_key: Option<String>,
    pub domain: Option<String>,
    pub template: Option<String>,
    pub debug: bool,
    #[sqlx(rename = "sandboxId")]
    pub sandbox_id: Option<String>,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Connection parameters handed to [`E2bHistoryRepository::record`].
///
/// `None` means the caller did not provide the field: matching treats it as
/// SQL NULL, and an update leaves the existing column untouched.
#[derive(Debug, Clone, Default)]
pub struct RecordE2bSandbox {
    pub api_url: Option<String>,
    pub sandbox_url: Option<String>,
    pub api_key: Option<String>,
    pub domain: Option<String>,
    pub template: Option<String>,
    pub debug: bool,
    pub sandbox_id: Option<String>,
}

/// Repository for `waw.waw_e2b_sandbox_history`.
#[derive(Clone)]
pub struct E2bHistoryRepository {
    db: Db,
}

impl E2bHistoryRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(TABLE)
    }

    /// Upsert a connection record, returning the stored row.
    pub async fn record(&self, cfg: &RecordE2bSandbox) -> Result<E2bSandboxRow, DbError> {
        let existing = self.find_matching(cfg).await?;
        if let Some(existing) = existing {
            return self.update_existing(&existing.id, cfg).await;
        }
        self.insert_new(cfg).await
    }

    /// Most recently used rows, newest first.
    pub async fn list(&self, limit: i64) -> Result<Vec<E2bSandboxRow>, DbError> {
        let sql = list_sql(&self.table());
        Ok(sqlx::query_as::<_, E2bSandboxRow>(&sql)
            .bind(limit)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Fetch by primary key.
    pub async fn get_by_id(&self, id: &str) -> Result<Option<E2bSandboxRow>, DbError> {
        let sql = format!("SELECT {COLUMNS} FROM {} WHERE \"id\" = $1", self.table());
        Ok(sqlx::query_as::<_, E2bSandboxRow>(&sql)
            .bind(id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Fetch by the unique `sandboxId` column.
    pub async fn get_by_sandbox_id(
        &self,
        sandbox_id: &str,
    ) -> Result<Option<E2bSandboxRow>, DbError> {
        let sql = format!(
            "SELECT {COLUMNS} FROM {} WHERE \"sandboxId\" = $1",
            self.table()
        );
        Ok(sqlx::query_as::<_, E2bSandboxRow>(&sql)
            .bind(sandbox_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Row count (diagnostics/tests).
    pub async fn count(&self) -> Result<i64, DbError> {
        let sql = format!("SELECT COUNT(*) FROM {}", self.table());
        Ok(sqlx::query_scalar(&sql).fetch_one(self.db.pool()).await?)
    }

    async fn find_matching(
        &self,
        cfg: &RecordE2bSandbox,
    ) -> Result<Option<E2bSandboxRow>, DbError> {
        let has_urls = cfg.api_url.is_some() || cfg.sandbox_url.is_some();
        let row = match (&cfg.sandbox_id, has_urls) {
            (Some(sandbox_id), true) => {
                let sql = format!(
                    "SELECT {COLUMNS} FROM {} WHERE \
                     \"sandboxId\" = $1 OR \
                     ($2::text IS NOT DISTINCT FROM \"apiUrl\" AND \
                      $3::text IS NOT DISTINCT FROM \"sandboxUrl\") \
                     LIMIT 1",
                    self.table()
                );
                sqlx::query_as::<_, E2bSandboxRow>(&sql)
                    .bind(sandbox_id)
                    .bind(cfg.api_url.as_deref())
                    .bind(cfg.sandbox_url.as_deref())
                    .fetch_optional(self.db.pool())
                    .await?
            }
            (Some(sandbox_id), false) => {
                let sql = format!(
                    "SELECT {COLUMNS} FROM {} WHERE \"sandboxId\" = $1 LIMIT 1",
                    self.table()
                );
                sqlx::query_as::<_, E2bSandboxRow>(&sql)
                    .bind(sandbox_id)
                    .fetch_optional(self.db.pool())
                    .await?
            }
            (None, true) => {
                let sql = format!(
                    "SELECT {COLUMNS} FROM {} WHERE \
                     $1::text IS NOT DISTINCT FROM \"apiUrl\" AND \
                     $2::text IS NOT DISTINCT FROM \"sandboxUrl\" \
                     LIMIT 1",
                    self.table()
                );
                sqlx::query_as::<_, E2bSandboxRow>(&sql)
                    .bind(cfg.api_url.as_deref())
                    .bind(cfg.sandbox_url.as_deref())
                    .fetch_optional(self.db.pool())
                    .await?
            }
            (None, false) => return Ok(None),
        };
        Ok(row)
    }

    async fn update_existing(
        &self,
        id: &str,
        cfg: &RecordE2bSandbox,
    ) -> Result<E2bSandboxRow, DbError> {
        let mut builder: sqlx::QueryBuilder<'_, sqlx::Postgres> =
            sqlx::QueryBuilder::new(format!("UPDATE {} SET ", self.table()));
        {
            let mut assignments = builder.separated(", ");
            // Prisma's update data omits `name` entirely; provided fields only.
            if let Some(api_url) = cfg.api_url.as_deref() {
                assignments
                    .push("\"apiUrl\" = ")
                    .push_bind_unseparated(api_url);
            }
            if let Some(sandbox_url) = cfg.sandbox_url.as_deref() {
                assignments
                    .push("\"sandboxUrl\" = ")
                    .push_bind_unseparated(sandbox_url);
            }
            if let Some(api_key) = cfg.api_key.as_deref() {
                assignments
                    .push("\"apiKey\" = ")
                    .push_bind_unseparated(api_key);
            }
            if let Some(domain) = cfg.domain.as_deref() {
                assignments
                    .push("\"domain\" = ")
                    .push_bind_unseparated(domain);
            }
            if let Some(template) = cfg.template.as_deref() {
                assignments
                    .push("\"template\" = ")
                    .push_bind_unseparated(template);
            }
            assignments
                .push("\"debug\" = ")
                .push_bind_unseparated(cfg.debug);
            if let Some(sandbox_id) = cfg.sandbox_id.as_deref() {
                assignments
                    .push("\"sandboxId\" = ")
                    .push_bind_unseparated(sandbox_id);
            }
            assignments
                .push("\"updatedAt\" = ")
                .push_bind_unseparated(datetime::now_utc());
        }
        builder
            .push(" WHERE \"id\" = ")
            .push_bind(id)
            .push(" RETURNING ")
            .push(COLUMNS);
        Ok(builder
            .build_query_as::<E2bSandboxRow>()
            .fetch_one(self.db.pool())
            .await?)
    }

    async fn insert_new(&self, cfg: &RecordE2bSandbox) -> Result<E2bSandboxRow, DbError> {
        let id = ids::new_uuid();
        // `name` and `createdAt` are left to their defaults, like Node's create.
        let sql = insert_sql(&self.table());
        Ok(sqlx::query_as::<_, E2bSandboxRow>(&sql)
            .bind(&id)
            .bind(cfg.api_url.as_deref())
            .bind(cfg.sandbox_url.as_deref())
            .bind(cfg.api_key.as_deref())
            .bind(cfg.domain.as_deref())
            .bind(cfg.template.as_deref())
            .bind(cfg.debug)
            .bind(cfg.sandbox_id.as_deref())
            .bind(datetime::now_utc())
            .fetch_one(self.db.pool())
            .await?)
    }
}

fn list_sql(table: &str) -> String {
    format!("SELECT {COLUMNS} FROM {table} ORDER BY \"updatedAt\" DESC LIMIT $1")
}

fn insert_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"apiUrl\", \"sandboxUrl\", \"apiKey\", \"domain\", \"template\", \
          \"debug\", \"sandboxId\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) \
         RETURNING {COLUMNS}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_keep_prisma_case() {
        for column in [
            "\"id\"",
            "\"name\"",
            "\"apiUrl\"",
            "\"sandboxUrl\"",
            "\"apiKey\"",
            "\"domain\"",
            "\"template\"",
            "\"debug\"",
            "\"sandboxId\"",
            "\"createdAt\"",
            "\"updatedAt\"",
        ] {
            assert!(COLUMNS.contains(column), "missing {column}");
        }
    }

    #[test]
    fn list_orders_by_updated_at_desc_with_limit() {
        let sql = list_sql("\"waw\".\"waw_e2b_sandbox_history\"");
        assert!(sql.contains("ORDER BY \"updatedAt\" DESC"));
        assert!(sql.ends_with("LIMIT $1"));
    }

    #[test]
    fn insert_leaves_name_and_created_at_to_column_defaults() {
        let sql = insert_sql("\"waw\".\"waw_e2b_sandbox_history\"");
        let columns_section = sql
            .split("VALUES")
            .next()
            .expect("insert has a column list");
        assert!(!columns_section.contains("\"name\""));
        assert!(!columns_section.contains("\"createdAt\""));
        assert!(columns_section.contains("\"updatedAt\""));
        assert!(sql.contains("RETURNING"));
        assert!(sql.contains("\"createdAt\""));
    }
}
