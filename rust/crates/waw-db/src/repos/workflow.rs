//! Workflow runs and saved templates.
//!
//! Mirrors `WorkflowRunnerService` (`waw_workflow_runs`) and
//! `WorkflowTemplateService` (`waw_workflow_templates`):
//!
//! - run ids are application UUIDs; `startedAt` uses the Prisma
//!   `CURRENT_TIMESTAMP` default; terminal updates set `endedAt`, `error`, and
//!   optional `resultJson`;
//! - template ids are Prisma `uuid()` values, `description` defaults to `""`,
//!   list ordering is `updatedAt DESC`, and updates always bump `updatedAt`
//!   (the column has no database default).
//!
//! `promptJson` is a required `jsonb` column; callers pass a JSON object.

use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;
use crate::ids;

const RUNS: &str = "waw_workflow_runs";
const TEMPLATES: &str = "waw_workflow_templates";

const RUN_COLUMNS: &str = r#""id", "sessionId", "userId", "status", "sandboxMode", "promptJson", "resources", "resultJson", "error", "startedAt", "endedAt""#;

const TEMPLATE_COLUMNS: &str =
    r#""id", "userId", "name", "description", "promptJson", "resources", "createdAt", "updatedAt""#;

/// A row from `waw.waw_workflow_runs`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WorkflowRunRow {
    pub id: String,
    #[sqlx(rename = "sessionId")]
    pub session_id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    pub status: String,
    #[sqlx(rename = "sandboxMode")]
    pub sandbox_mode: String,
    #[sqlx(rename = "promptJson")]
    pub prompt_json: Value,
    pub resources: Option<Value>,
    #[sqlx(rename = "resultJson")]
    pub result_json: Option<Value>,
    pub error: Option<String>,
    #[sqlx(rename = "startedAt")]
    pub started_at: NaiveDateTime,
    #[sqlx(rename = "endedAt")]
    pub ended_at: Option<NaiveDateTime>,
}

/// Input for [`WorkflowRepository::create_run`].
#[derive(Debug, Clone)]
pub struct CreateWorkflowRun {
    /// `None` generates a UUID, matching Node's `randomUUID()`.
    pub id: Option<String>,
    pub session_id: String,
    pub user_id: String,
    pub status: String,
    pub sandbox_mode: String,
    pub prompt_json: Value,
    pub resources: Option<Value>,
}

/// Status/progress update for [`WorkflowRepository::update_run_status`].
///
/// `ended_at`: `None` leaves the column unchanged. `error` and `result_json`
/// are tri-state where the outer `None` means "leave unchanged" (Node passes
/// `undefined`) and `Some(None)` / `Some(Value::Null)` explicitly write NULL.
#[derive(Debug, Clone)]
pub struct WorkflowRunPatch {
    pub status: String,
    pub ended_at: Option<NaiveDateTime>,
    pub error: Option<Option<String>>,
    pub result_json: Option<Value>,
}

/// A row from `waw.waw_workflow_templates`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct WorkflowTemplateRow {
    pub id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    pub name: String,
    pub description: String,
    #[sqlx(rename = "promptJson")]
    pub prompt_json: Value,
    pub resources: Option<Value>,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Input for [`WorkflowRepository::create_template`].
#[derive(Debug, Clone)]
pub struct CreateWorkflowTemplate {
    pub user_id: String,
    pub name: String,
    /// `None` uses the Prisma `''` default.
    pub description: Option<String>,
    pub prompt_json: Value,
    pub resources: Option<Value>,
}

/// Partial update for [`WorkflowRepository::update_template`].
#[derive(Debug, Clone, Default)]
pub struct UpdateWorkflowTemplate {
    pub name: Option<String>,
    pub description: Option<String>,
    pub prompt_json: Option<Value>,
    pub resources: Option<Value>,
}

/// Repository for workflow runs and templates.
#[derive(Clone)]
pub struct WorkflowRepository {
    db: Db,
}

impl WorkflowRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn runs_table(&self) -> String {
        self.db.waw_table(RUNS)
    }

    fn templates_table(&self) -> String {
        self.db.waw_table(TEMPLATES)
    }

    /// Insert a queued run. `startedAt` is left to the column default exactly
    /// like Node's `wawWorkflowRun.create`.
    pub async fn create_run(&self, input: CreateWorkflowRun) -> Result<WorkflowRunRow, DbError> {
        let id = input.id.unwrap_or_else(ids::new_uuid);
        let sql = insert_run_sql(&self.runs_table());
        Ok(sqlx::query_as::<_, WorkflowRunRow>(&sql)
            .bind(&id)
            .bind(&input.session_id)
            .bind(&input.user_id)
            .bind(&input.status)
            .bind(&input.sandbox_mode)
            .bind(&input.prompt_json)
            .bind(input.resources.as_ref())
            .fetch_one(self.db.pool())
            .await?)
    }

    /// Fetch one run owned by `user_id`.
    pub async fn get_run(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<WorkflowRunRow>, DbError> {
        let sql = format!(
            "SELECT {RUN_COLUMNS} FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.runs_table()
        );
        Ok(sqlx::query_as::<_, WorkflowRunRow>(&sql)
            .bind(run_id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Fetch just the stored prompt graph.
    pub async fn get_run_prompt(
        &self,
        user_id: &str,
        run_id: &str,
    ) -> Result<Option<Value>, DbError> {
        let sql = format!(
            "SELECT \"promptJson\" FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.runs_table()
        );
        Ok(sqlx::query_scalar(&sql)
            .bind(run_id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// List a user's runs newest first, optionally limited to one session.
    pub async fn list_runs(
        &self,
        user_id: &str,
        limit: i64,
        session_id: Option<&str>,
    ) -> Result<Vec<WorkflowRunRow>, DbError> {
        let mut builder: QueryBuilder<'_, Postgres> = QueryBuilder::new(format!(
            "SELECT {RUN_COLUMNS} FROM {} WHERE \"userId\" = ",
            self.runs_table()
        ));
        builder.push_bind(user_id);
        if let Some(session_id) = session_id {
            builder.push(" AND \"sessionId\" = ").push_bind(session_id);
        }
        builder
            .push(" ORDER BY \"startedAt\" DESC LIMIT ")
            .push_bind(limit);
        Ok(builder
            .build_query_as::<WorkflowRunRow>()
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Update status plus optional terminal fields.
    pub async fn update_run_status(
        &self,
        run_id: &str,
        patch: WorkflowRunPatch,
    ) -> Result<bool, DbError> {
        let mut builder: QueryBuilder<'_, Postgres> =
            QueryBuilder::new(format!("UPDATE {} SET ", self.runs_table()));
        {
            let mut assignments = builder.separated(", ");
            assignments
                .push("\"status\" = ")
                .push_bind_unseparated(patch.status);
            if let Some(ended_at) = patch.ended_at {
                assignments
                    .push("\"endedAt\" = ")
                    .push_bind_unseparated(ended_at);
            }
            if let Some(error) = patch.error {
                assignments
                    .push("\"error\" = ")
                    .push_bind_unseparated(error);
            }
            if let Some(result_json) = patch.result_json {
                assignments
                    .push("\"resultJson\" = ")
                    .push_bind_unseparated(result_json);
            }
        }
        builder.push(" WHERE \"id\" = ").push_bind(run_id);
        let result = builder.build().execute(self.db.pool()).await?;
        Ok(result.rows_affected() > 0)
    }

    /// List a user's templates, newest first.
    pub async fn list_templates(&self, user_id: &str) -> Result<Vec<WorkflowTemplateRow>, DbError> {
        let sql = format!(
            "SELECT {TEMPLATE_COLUMNS} FROM {} WHERE \"userId\" = $1 \
             ORDER BY \"updatedAt\" DESC",
            self.templates_table()
        );
        Ok(sqlx::query_as::<_, WorkflowTemplateRow>(&sql)
            .bind(user_id)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Fetch one template owned by `user_id`.
    pub async fn get_template(
        &self,
        user_id: &str,
        template_id: &str,
    ) -> Result<Option<WorkflowTemplateRow>, DbError> {
        let sql = format!(
            "SELECT {TEMPLATE_COLUMNS} FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.templates_table()
        );
        Ok(sqlx::query_as::<_, WorkflowTemplateRow>(&sql)
            .bind(template_id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Insert a template with a Prisma-style UUID and explicit timestamps.
    pub async fn create_template(
        &self,
        input: CreateWorkflowTemplate,
    ) -> Result<WorkflowTemplateRow, DbError> {
        let id = ids::new_uuid();
        let now = datetime::now_utc();
        let description = input.description.unwrap_or_default();
        let sql = insert_template_sql(&self.templates_table());
        sqlx::query(&sql)
            .bind(&id)
            .bind(&input.user_id)
            .bind(&input.name)
            .bind(&description)
            .bind(&input.prompt_json)
            .bind(input.resources.as_ref())
            .bind(now)
            .bind(now)
            .execute(self.db.pool())
            .await?;
        Ok(WorkflowTemplateRow {
            id,
            user_id: input.user_id,
            name: input.name,
            description,
            prompt_json: input.prompt_json,
            resources: input.resources,
            created_at: now,
            updated_at: now,
        })
    }

    /// Apply a partial template update, bumping `updatedAt`.
    pub async fn update_template(
        &self,
        user_id: &str,
        template_id: &str,
        patch: UpdateWorkflowTemplate,
    ) -> Result<Option<WorkflowTemplateRow>, DbError> {
        let now = datetime::now_utc();
        let mut builder: QueryBuilder<'_, Postgres> =
            QueryBuilder::new(format!("UPDATE {} SET ", self.templates_table()));
        {
            let mut assignments = builder.separated(", ");
            if let Some(name) = patch.name {
                assignments.push("\"name\" = ").push_bind_unseparated(name);
            }
            if let Some(description) = patch.description {
                assignments
                    .push("\"description\" = ")
                    .push_bind_unseparated(description);
            }
            if let Some(prompt_json) = patch.prompt_json {
                assignments
                    .push("\"promptJson\" = ")
                    .push_bind_unseparated(prompt_json);
            }
            if let Some(resources) = patch.resources {
                assignments
                    .push("\"resources\" = ")
                    .push_bind_unseparated(resources);
            }
            assignments
                .push("\"updatedAt\" = ")
                .push_bind_unseparated(now);
        }
        builder
            .push(" WHERE \"id\" = ")
            .push_bind(template_id)
            .push(" AND \"userId\" = ")
            .push_bind(user_id);
        let result = builder.build().execute(self.db.pool()).await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        self.get_template(user_id, template_id).await
    }

    /// Delete a template owned by `user_id`.
    pub async fn delete_template(&self, user_id: &str, template_id: &str) -> Result<bool, DbError> {
        let sql = format!(
            "DELETE FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.templates_table()
        );
        let result = sqlx::query(&sql)
            .bind(template_id)
            .bind(user_id)
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }
}

fn insert_run_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"sessionId\", \"userId\", \"status\", \"sandboxMode\", \"promptJson\", \
          \"resources\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7) \
         RETURNING {RUN_COLUMNS}"
    )
}

fn insert_template_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"userId\", \"name\", \"description\", \"promptJson\", \"resources\", \
          \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_insert_keeps_prompt_and_default_started_at() {
        let sql = insert_run_sql("\"waw\".\"waw_workflow_runs\"");
        let columns_section = sql
            .split("VALUES")
            .next()
            .expect("insert has a column list");
        assert!(sql.contains("\"promptJson\""));
        assert!(sql.contains("\"sandboxMode\""));
        assert!(sql.contains("\"resources\""));
        assert!(!columns_section.contains("\"startedAt\""));
        assert!(sql.contains("RETURNING"));
    }

    #[test]
    fn template_insert_supplies_updated_at_and_created_at() {
        let sql = insert_template_sql("\"waw\".\"waw_workflow_templates\"");
        assert!(sql.contains("\"createdAt\""));
        assert!(sql.contains("\"updatedAt\""));
        assert!(sql.contains("\"promptJson\""));
    }
}
