//! Workspace settings and Codex-style workspace projects.
//!
//! Mirrors `WorkspaceSettingsService` and `WorkspaceProjectsStore`:
//! - `waw_workspace_settings` is a `"global"` singleton with a required JSON
//!   `shellPolicy` and an optional JSON `shellProxy`;
//! - `waw_workspace_projects` ids are application-generated (`wp` + 12 hex),
//!   list ordering is `updatedAt DESC, id DESC`, and list/get include the
//!   number of sessions attached to the project (`_count.sessions`).
//!
//! Projects and sessions have a foreign key with `ON DELETE SET NULL`, so
//! deleting a project does not delete its sessions.

use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;

const SETTINGS: &str = "waw_workspace_settings";
const PROJECTS: &str = "waw_workspace_projects";
const SESSIONS: &str = "waw_sessions";

const SETTINGS_COLUMNS: &str = r#""id", "workspaceRoot", "shellPolicy", "shellProxy", "updatedAt""#;

/// A row from `waw.waw_workspace_settings`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WorkspaceSettingsRow {
    pub id: String,
    #[sqlx(rename = "workspaceRoot")]
    pub workspace_root: String,
    #[sqlx(rename = "shellPolicy")]
    pub shell_policy: Value,
    #[sqlx(rename = "shellProxy")]
    pub shell_proxy: Option<Value>,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// A row from `waw.waw_workspace_projects`, with the attached session count.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WorkspaceProjectRow {
    pub id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    pub name: String,
    #[sqlx(rename = "primaryRoot")]
    pub primary_root: String,
    #[sqlx(rename = "extraRoots")]
    pub extra_roots: Value,
    #[sqlx(rename = "remoteTargetId")]
    pub remote_target_id: Option<String>,
    pub archived: bool,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
    #[sqlx(rename = "sessionCount")]
    pub session_count: i64,
}

/// Input for [`WorkspaceProjectRepository::create`].
#[derive(Debug, Clone)]
pub struct CreateWorkspaceProject {
    pub user_id: String,
    pub name: String,
    pub primary_root: String,
    pub extra_roots: Vec<String>,
    pub remote_target_id: Option<String>,
}

/// Partial update for [`WorkspaceProjectRepository::update`].
///
/// `remote_target_id` is tri-state: `None` keeps the current value,
/// `Some(None)` clears it.
#[derive(Debug, Clone, Default)]
pub struct WorkspaceProjectPatch {
    pub name: Option<String>,
    pub primary_root: Option<String>,
    pub extra_roots: Option<Vec<String>>,
    pub remote_target_id: Option<Option<String>>,
    pub archived: Option<bool>,
}

/// Repository for `waw.waw_workspace_settings`.
#[derive(Clone)]
pub struct WorkspaceSettingsRepository {
    db: Db,
}

impl WorkspaceSettingsRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(SETTINGS)
    }

    /// Load the singleton row; `None` means the service should build and
    /// persist its default (matching the Node `loadPrisma` fallback).
    pub async fn get_global(&self) -> Result<Option<WorkspaceSettingsRow>, DbError> {
        let sql = format!(
            "SELECT {SETTINGS_COLUMNS} FROM {} WHERE \"id\" = 'global'",
            self.table()
        );
        Ok(sqlx::query_as::<_, WorkspaceSettingsRow>(&sql)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Persist the global settings (Prisma upsert on `id = 'global'`).
    pub async fn upsert_global(
        &self,
        workspace_root: &str,
        shell_policy: &Value,
        shell_proxy: Option<&Value>,
    ) -> Result<WorkspaceSettingsRow, DbError> {
        let sql = upsert_settings_sql(&self.table());
        Ok(sqlx::query_as::<_, WorkspaceSettingsRow>(&sql)
            .bind(workspace_root)
            .bind(shell_policy)
            .bind(shell_proxy)
            .bind(datetime::now_utc())
            .fetch_one(self.db.pool())
            .await?)
    }
}

/// Repository for `waw.waw_workspace_projects`.
#[derive(Clone)]
pub struct WorkspaceProjectRepository {
    db: Db,
}

impl WorkspaceProjectRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(PROJECTS)
    }

    fn sessions_table(&self) -> String {
        self.db.waw_table(SESSIONS)
    }

    fn select_with_count(&self) -> String {
        let projects = self.table();
        let sessions = self.sessions_table();
        format!(
            "SELECT p.\"id\", p.\"userId\", p.\"name\", p.\"primaryRoot\", \
                    p.\"extraRoots\", p.\"remoteTargetId\", p.\"archived\", \
                    p.\"createdAt\", p.\"updatedAt\", \
                    (SELECT COUNT(*) FROM {sessions} s WHERE s.\"workspaceId\" = p.\"id\") \
                      AS \"sessionCount\" \
             FROM {projects} p"
        )
    }

    /// List a user's projects, newest first. Archived projects are excluded
    /// unless `include_archived` is set.
    pub async fn list(
        &self,
        user_id: &str,
        include_archived: bool,
    ) -> Result<Vec<WorkspaceProjectRow>, DbError> {
        let mut sql = format!("{} WHERE p.\"userId\" = $1", self.select_with_count());
        if !include_archived {
            sql.push_str(" AND p.\"archived\" = false");
        }
        sql.push_str(" ORDER BY p.\"updatedAt\" DESC, p.\"id\" DESC");
        Ok(sqlx::query_as::<_, WorkspaceProjectRow>(&sql)
            .bind(user_id)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Fetch one project owned by `user_id`.
    pub async fn get(
        &self,
        user_id: &str,
        id: &str,
    ) -> Result<Option<WorkspaceProjectRow>, DbError> {
        let sql = format!(
            "{} WHERE p.\"id\" = $1 AND p.\"userId\" = $2",
            self.select_with_count()
        );
        Ok(sqlx::query_as::<_, WorkspaceProjectRow>(&sql)
            .bind(id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Insert a project. The id and both timestamps are generated here, just
    /// like `WorkspaceProjectsStore.create`.
    pub async fn create(
        &self,
        input: CreateWorkspaceProject,
    ) -> Result<WorkspaceProjectRow, DbError> {
        let id = crate::ids::workspace_project_id();
        let now = datetime::now_utc();
        let extra_roots = string_array_value(&input.extra_roots);
        let sql = insert_project_sql(&self.table());
        sqlx::query(&sql)
            .bind(&id)
            .bind(&input.user_id)
            .bind(&input.name)
            .bind(&input.primary_root)
            .bind(&extra_roots)
            .bind(input.remote_target_id.as_deref())
            .bind(false)
            .bind(now)
            .bind(now)
            .execute(self.db.pool())
            .await?;
        Ok(WorkspaceProjectRow {
            id,
            user_id: input.user_id,
            name: input.name,
            primary_root: input.primary_root,
            extra_roots,
            remote_target_id: input.remote_target_id,
            archived: false,
            created_at: now,
            updated_at: now,
            session_count: 0,
        })
    }

    /// Apply a partial update, bumping `updatedAt`. Returns `None` when the
    /// project does not exist for this user.
    pub async fn update(
        &self,
        user_id: &str,
        id: &str,
        patch: WorkspaceProjectPatch,
    ) -> Result<Option<WorkspaceProjectRow>, DbError> {
        let now = datetime::now_utc();
        let mut builder: QueryBuilder<'_, Postgres> =
            QueryBuilder::new(format!("UPDATE {} SET ", self.table()));
        {
            let mut assignments = builder.separated(", ");
            if let Some(name) = patch.name {
                assignments.push("\"name\" = ").push_bind_unseparated(name);
            }
            if let Some(primary_root) = patch.primary_root {
                assignments
                    .push("\"primaryRoot\" = ")
                    .push_bind_unseparated(primary_root);
            }
            if let Some(extra_roots) = patch.extra_roots {
                assignments
                    .push("\"extraRoots\" = ")
                    .push_bind_unseparated(string_array_value(&extra_roots));
            }
            if let Some(remote_target_id) = patch.remote_target_id {
                assignments
                    .push("\"remoteTargetId\" = ")
                    .push_bind_unseparated(remote_target_id);
            }
            if let Some(archived) = patch.archived {
                assignments
                    .push("\"archived\" = ")
                    .push_bind_unseparated(archived);
            }
            assignments
                .push("\"updatedAt\" = ")
                .push_bind_unseparated(now);
        }
        builder
            .push(" WHERE \"id\" = ")
            .push_bind(id)
            .push(" AND \"userId\" = ")
            .push_bind(user_id);
        let result = builder.build().execute(self.db.pool()).await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        self.get(user_id, id).await
    }

    /// Delete a project (sessions keep existing with a NULL `workspaceId`).
    pub async fn delete(&self, user_id: &str, id: &str) -> Result<bool, DbError> {
        let sql = format!(
            "DELETE FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(id)
            .bind(user_id)
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }
}

fn upsert_settings_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} (\"id\", \"workspaceRoot\", \"shellPolicy\", \"shellProxy\", \
          \"updatedAt\") \
         VALUES ('global', $1, $2, $3, $4) \
         ON CONFLICT (\"id\") DO UPDATE SET \
           \"workspaceRoot\" = EXCLUDED.\"workspaceRoot\", \
           \"shellPolicy\" = EXCLUDED.\"shellPolicy\", \
           \"shellProxy\" = EXCLUDED.\"shellProxy\", \
           \"updatedAt\" = EXCLUDED.\"updatedAt\" \
         RETURNING {SETTINGS_COLUMNS}"
    )
}

fn insert_project_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"userId\", \"name\", \"primaryRoot\", \"extraRoots\", \"remoteTargetId\", \
          \"archived\", \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)"
    )
}

fn string_array_value(values: &[String]) -> Value {
    Value::Array(values.iter().cloned().map(Value::String).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_upsert_is_explicit_about_updated_at() {
        let sql = upsert_settings_sql("\"waw\".\"waw_workspace_settings\"");
        assert!(sql.contains("\"workspaceRoot\""));
        assert!(sql.contains("\"shellPolicy\""));
        assert!(sql.contains("\"shellProxy\""));
        assert!(sql.contains("\"updatedAt\" = EXCLUDED.\"updatedAt\""));
        assert!(sql.contains("VALUES ('global', $1, $2, $3, $4)"));
    }

    #[test]
    fn project_insert_supplies_updated_at() {
        let sql = insert_project_sql("\"waw\".\"waw_workspace_projects\"");
        assert!(sql.contains("\"createdAt\""));
        assert!(sql.contains("\"updatedAt\""));
        assert!(sql.contains("\"extraRoots\""));
    }

    #[tokio::test]
    async fn project_count_subquery_aliases_session_count() {
        let db = crate::db::Db::from_pool(
            sqlx::postgres::PgPoolOptions::new()
                .connect_lazy("postgres://u:p@127.0.0.1:1/db")
                .expect("lazy pool"),
            "waw_test",
            None,
        )
        .expect("valid");
        let repo = WorkspaceProjectRepository::new(db);
        let sql = repo.select_with_count();
        assert!(sql.contains("AS \"sessionCount\""));
        assert!(sql.contains("\"waw_test\".\"waw_sessions\" s"));
        assert!(sql.contains("s.\"workspaceId\" = p.\"id\""));
    }

    #[test]
    fn string_arrays_serialize_as_json_arrays() {
        assert_eq!(
            string_array_value(&["/a".to_owned(), "/b".to_owned()]),
            serde_json::json!(["/a", "/b"])
        );
        assert_eq!(string_array_value(&[]), serde_json::json!([]));
    }
}
