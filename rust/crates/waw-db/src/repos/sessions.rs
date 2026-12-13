//! Sessions, session memory, and session-run metrics.
//!
//! Mirrors `PrismaSessionStore`, `PrismaConversationMemory` (PG leg only), and
//! `SessionRunService` in `services/agent-service`:
//!
//! - session ids are `s` + 10 lowercase hex (Node's `newSessionId`);
//! - list ordering is `createdAt DESC, id DESC`; metadata updates always bump
//!   `updatedAt` (the Prisma column has no database default);
//! - memory rows are keyed by `sessionId`, but reads take `(sessionId, userId)`
//!   like the Node `findFirst`; flushing resolves the owner from the session
//!   row first;
//! - `waw_session_runs` records one row per request (`requestId` is unique)
//!   and is finished by updating that request id.
//!
//! Cascade deletes are left to the database (`ON DELETE CASCADE` from
//! sessions to memory and runs); this repository never deletes children
//! manually.

use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;
use crate::json;
use crate::{ids, schema};

const SESSIONS: &str = "waw_sessions";
const MEMORY: &str = "waw_session_memory";
const RUNS: &str = "waw_session_runs";

const SESSION_COLUMNS: &str = r#""id", "userId", "title", "archived", "activeModelId", "reasoningEffort", "gitBranch", "gitRemote", "boundWorkflowTemplateId", "remoteTargetId", "workspaceId", "createdAt", "updatedAt""#;

const MEMORY_COLUMNS: &str =
    r#""sessionId", "userId", "llmMessages", "uiMessages", "checkpoint", "updatedAt""#;

const RUN_COLUMNS: &str = r#""id", "sessionId", "userId", "requestId", "startedAt", "endedAt", "durationMs", "contextTokensUsed", "contextLimit", "compressed", "outcome""#;

/// A row from `waw.waw_sessions`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SessionRow {
    pub id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    pub title: String,
    pub archived: bool,
    #[sqlx(rename = "activeModelId")]
    pub active_model_id: Option<String>,
    #[sqlx(rename = "reasoningEffort")]
    pub reasoning_effort: Option<String>,
    #[sqlx(rename = "gitBranch")]
    pub git_branch: Option<String>,
    #[sqlx(rename = "gitRemote")]
    pub git_remote: Option<String>,
    #[sqlx(rename = "boundWorkflowTemplateId")]
    pub bound_workflow_template_id: Option<String>,
    #[sqlx(rename = "remoteTargetId")]
    pub remote_target_id: Option<String>,
    #[sqlx(rename = "workspaceId")]
    pub workspace_id: Option<String>,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Input for [`SessionRepository::create`].
#[derive(Debug, Clone, Default)]
pub struct CreateSessionInput {
    pub user_id: String,
    pub title: Option<String>,
    pub git_branch: Option<String>,
    pub git_remote: Option<String>,
    pub workspace_id: Option<String>,
}

/// Partial metadata update for [`SessionRepository::update_meta`].
///
/// Each field is tri-state: `None` keeps the current value, `Some(None)` sets
/// SQL NULL, `Some(Some(value))` writes the value. For
/// `bound_workflow_template_id`, `remote_target_id`, and `workspace_id`, the
/// Node store maps an empty string to NULL, which this repository does too.
#[derive(Debug, Clone, Default)]
pub struct SessionMetaPatch {
    pub active_model_id: Option<Option<String>>,
    pub reasoning_effort: Option<Option<String>>,
    pub git_branch: Option<Option<String>>,
    pub git_remote: Option<Option<String>>,
    pub bound_workflow_template_id: Option<Option<String>>,
    pub remote_target_id: Option<Option<String>>,
    pub workspace_id: Option<Option<String>>,
}

/// Repository for `waw.waw_sessions`.
#[derive(Clone)]
pub struct SessionRepository {
    db: Db,
}

impl SessionRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(SESSIONS)
    }

    fn memory_table(&self) -> String {
        self.db.waw_table(MEMORY)
    }

    fn runs_table(&self) -> String {
        self.db.waw_table(RUNS)
    }

    /// Insert a session with Node's `s` + 10 hex id and explicit timestamps.
    pub async fn create(&self, input: CreateSessionInput) -> Result<SessionRow, DbError> {
        let id = ids::session_id();
        let title = input.title.unwrap_or_else(|| "新会话".to_owned());
        let now = datetime::now_utc();
        let sql = insert_session_sql(&self.table());
        let row = sqlx::query_as::<_, SessionRow>(&sql)
            .bind(&id)
            .bind(&input.user_id)
            .bind(&title)
            .bind(false)
            .bind(input.git_branch)
            .bind(input.git_remote)
            .bind(input.workspace_id)
            .bind(now)
            .bind(now)
            .fetch_one(self.db.pool())
            .await?;
        Ok(row)
    }

    /// List a user's sessions, newest first (`createdAt DESC, id DESC`).
    pub async fn list(
        &self,
        user_id: &str,
        include_archived: bool,
    ) -> Result<Vec<SessionRow>, DbError> {
        let mut sql = format!(
            "SELECT {SESSION_COLUMNS} FROM {} WHERE \"userId\" = $1",
            self.table()
        );
        if !include_archived {
            sql.push_str(" AND \"archived\" = false");
        }
        sql.push_str(" ORDER BY \"createdAt\" DESC, \"id\" DESC");
        Ok(sqlx::query_as::<_, SessionRow>(&sql)
            .bind(user_id)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Fetch one session owned by `user_id`.
    pub async fn get(
        &self,
        user_id: &str,
        session_id: &str,
    ) -> Result<Option<SessionRow>, DbError> {
        let sql = format!(
            "SELECT {SESSION_COLUMNS} FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        Ok(sqlx::query_as::<_, SessionRow>(&sql)
            .bind(session_id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// The owner of a session id (used before flushing memory, exactly like
    /// `flushPgNow`'s `findFirst({id})`).
    pub async fn owner_user_id(&self, session_id: &str) -> Result<Option<String>, DbError> {
        let sql = format!("SELECT \"userId\" FROM {} WHERE \"id\" = $1", self.table());
        let owner: Option<String> = sqlx::query_scalar(&sql)
            .bind(session_id)
            .fetch_optional(self.db.pool())
            .await?;
        Ok(owner)
    }

    /// Bump `updatedAt` without changing anything else.
    pub async fn touch(&self, user_id: &str, session_id: &str) -> Result<bool, DbError> {
        let sql = format!(
            "UPDATE {} SET \"updatedAt\" = $3 WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(session_id)
            .bind(user_id)
            .bind(datetime::now_utc())
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }

    /// Rename a session.
    pub async fn rename(
        &self,
        user_id: &str,
        session_id: &str,
        title: &str,
    ) -> Result<bool, DbError> {
        let sql = format!(
            "UPDATE {} SET \"title\" = $3, \"updatedAt\" = $4 \
             WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(session_id)
            .bind(user_id)
            .bind(title)
            .bind(datetime::now_utc())
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }

    /// Archive or unarchive and return the updated row (`None` if missing).
    pub async fn set_archived(
        &self,
        user_id: &str,
        session_id: &str,
        archived: bool,
    ) -> Result<Option<SessionRow>, DbError> {
        let sql = format!(
            "UPDATE {} SET \"archived\" = $3, \"updatedAt\" = $4 \
             WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(session_id)
            .bind(user_id)
            .bind(archived)
            .bind(datetime::now_utc())
            .execute(self.db.pool())
            .await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        self.get(user_id, session_id).await
    }

    /// Delete a session; memory and run rows cascade in PostgreSQL.
    pub async fn delete(&self, user_id: &str, session_id: &str) -> Result<bool, DbError> {
        let sql = format!(
            "DELETE FROM {} WHERE \"id\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(session_id)
            .bind(user_id)
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }

    /// Delete every non-archived session for a user and return the ids, which
    /// is the net effect of Node's `clearActive`.
    pub async fn clear_active(&self, user_id: &str) -> Result<Vec<String>, DbError> {
        let sql = format!(
            "DELETE FROM {} WHERE \"userId\" = $1 AND \"archived\" = false RETURNING \"id\"",
            self.table()
        );
        Ok(sqlx::query_scalar(&sql)
            .bind(user_id)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Apply a metadata patch and return the updated row.
    pub async fn update_meta(
        &self,
        user_id: &str,
        session_id: &str,
        patch: SessionMetaPatch,
    ) -> Result<Option<SessionRow>, DbError> {
        let now = datetime::now_utc();
        let mut builder: QueryBuilder<'_, Postgres> =
            QueryBuilder::new(format!("UPDATE {} SET ", self.table()));
        {
            let mut assignments = builder.separated(", ");
            push_optional(
                &mut assignments,
                "\"activeModelId\" = ",
                patch.active_model_id,
            );
            push_optional(
                &mut assignments,
                "\"reasoningEffort\" = ",
                patch.reasoning_effort,
            );
            push_optional(&mut assignments, "\"gitBranch\" = ", patch.git_branch);
            push_optional(&mut assignments, "\"gitRemote\" = ", patch.git_remote);
            push_optional(
                &mut assignments,
                "\"boundWorkflowTemplateId\" = ",
                patch.bound_workflow_template_id.map(blank_to_none),
            );
            push_optional(
                &mut assignments,
                "\"remoteTargetId\" = ",
                patch.remote_target_id.map(blank_to_none),
            );
            push_optional(
                &mut assignments,
                "\"workspaceId\" = ",
                patch.workspace_id.map(blank_to_none),
            );
            assignments
                .push("\"updatedAt\" = ")
                .push_bind_unseparated(now);
        }
        builder
            .push(" WHERE \"id\" = ")
            .push_bind(session_id)
            .push(" AND \"userId\" = ")
            .push_bind(user_id);
        let result = builder.build().execute(self.db.pool()).await?;
        if result.rows_affected() == 0 {
            return Ok(None);
        }
        self.get(user_id, session_id).await
    }

    /// Repository for `waw.waw_session_memory`.
    pub fn memory(&self) -> SessionMemoryRepository {
        SessionMemoryRepository {
            db: self.db.clone(),
        }
    }

    /// Repository for `waw.waw_session_runs`.
    pub fn runs(&self) -> SessionRunRepository {
        SessionRunRepository {
            db: self.db.clone(),
        }
    }

    /// Exposed for diagnostics/tests.
    pub fn memory_table_name(&self) -> String {
        self.memory_table()
    }

    /// Exposed for diagnostics/tests.
    pub fn runs_table_name(&self) -> String {
        self.runs_table()
    }
}

/// A row from `waw.waw_session_memory`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SessionMemoryRow {
    #[sqlx(rename = "sessionId")]
    pub session_id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    #[sqlx(rename = "llmMessages")]
    pub llm_messages: Value,
    #[sqlx(rename = "uiMessages")]
    pub ui_messages: Value,
    pub checkpoint: Option<Value>,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Upsert payload for [`SessionMemoryRepository::upsert`]. `checkpoint` is
/// SQL NULL when `None`; `llm_messages`/`ui_messages` should be JSON arrays
/// (use [`SessionMemoryUpsert::empty`] for the Prisma `[]` defaults).
#[derive(Debug, Clone)]
pub struct SessionMemoryUpsert {
    pub session_id: String,
    pub user_id: String,
    pub llm_messages: Value,
    pub ui_messages: Value,
    pub checkpoint: Option<Value>,
}

impl SessionMemoryUpsert {
    /// Empty snapshot with the Prisma defaults (`[]`, `[]`, NULL checkpoint).
    pub fn empty(session_id: impl Into<String>, user_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            user_id: user_id.into(),
            llm_messages: json::empty_array(),
            ui_messages: json::empty_array(),
            checkpoint: None,
        }
    }
}

/// Repository for `waw.waw_session_memory`.
#[derive(Clone)]
pub struct SessionMemoryRepository {
    db: Db,
}

impl SessionMemoryRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(MEMORY)
    }

    /// Read one snapshot scoped to its owner (Node's `findFirst`).
    pub async fn get(
        &self,
        session_id: &str,
        user_id: &str,
    ) -> Result<Option<SessionMemoryRow>, DbError> {
        let sql = format!(
            "SELECT {MEMORY_COLUMNS} FROM {} WHERE \"sessionId\" = $1 AND \"userId\" = $2",
            self.table()
        );
        Ok(sqlx::query_as::<_, SessionMemoryRow>(&sql)
            .bind(session_id)
            .bind(user_id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Insert or replace the snapshot keyed by `sessionId`.
    pub async fn upsert(&self, input: SessionMemoryUpsert) -> Result<SessionMemoryRow, DbError> {
        let sql = upsert_memory_sql(&self.table());
        Ok(sqlx::query_as::<_, SessionMemoryRow>(&sql)
            .bind(&input.session_id)
            .bind(&input.user_id)
            .bind(&input.llm_messages)
            .bind(&input.ui_messages)
            .bind(input.checkpoint.as_ref())
            .bind(datetime::now_utc())
            .fetch_one(self.db.pool())
            .await?)
    }

    /// Delete a user's snapshot for a session.
    pub async fn delete(&self, session_id: &str, user_id: &str) -> Result<bool, DbError> {
        let sql = format!(
            "DELETE FROM {} WHERE \"sessionId\" = $1 AND \"userId\" = $2",
            self.table()
        );
        let result = sqlx::query(&sql)
            .bind(session_id)
            .bind(user_id)
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }
}

/// A row from `waw.waw_session_runs`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct SessionRunRow {
    pub id: String,
    #[sqlx(rename = "sessionId")]
    pub session_id: String,
    #[sqlx(rename = "userId")]
    pub user_id: String,
    #[sqlx(rename = "requestId")]
    pub request_id: String,
    #[sqlx(rename = "startedAt")]
    pub started_at: NaiveDateTime,
    #[sqlx(rename = "endedAt")]
    pub ended_at: Option<NaiveDateTime>,
    #[sqlx(rename = "durationMs")]
    pub duration_ms: Option<i32>,
    #[sqlx(rename = "contextTokensUsed")]
    pub context_tokens_used: Option<i32>,
    #[sqlx(rename = "contextLimit")]
    pub context_limit: Option<i32>,
    pub compressed: bool,
    pub outcome: Option<String>,
}

/// Input for [`SessionRunRepository::start`].
#[derive(Debug, Clone)]
pub struct StartSessionRun {
    pub session_id: String,
    pub user_id: String,
    pub request_id: String,
    pub context_limit: Option<i32>,
}

/// Latest outcome per session, used by the sidebar status dots.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct SessionOutcome {
    #[sqlx(rename = "session_id")]
    pub session_id: String,
    pub outcome: String,
}

/// Repository for `waw.waw_session_runs`.
#[derive(Clone)]
pub struct SessionRunRepository {
    db: Db,
}

impl SessionRunRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn table(&self) -> String {
        self.db.waw_table(RUNS)
    }

    /// Insert a run row; the id is a UUID and `startedAt` is supplied
    /// explicitly (the Prisma column also has a `CURRENT_TIMESTAMP` default).
    pub async fn start(&self, input: StartSessionRun) -> Result<SessionRunRow, DbError> {
        let id = ids::new_uuid();
        let sql = insert_run_sql(&self.table());
        Ok(sqlx::query_as::<_, SessionRunRow>(&sql)
            .bind(&id)
            .bind(&input.session_id)
            .bind(&input.user_id)
            .bind(&input.request_id)
            .bind(datetime::now_utc())
            .bind(input.context_limit)
            .fetch_one(self.db.pool())
            .await?)
    }

    /// Finish the run identified by `requestId` (Node's `finishRun`).
    pub async fn finish(
        &self,
        request_id: &str,
        duration_ms: i32,
        context_tokens_used: Option<i32>,
        compressed: bool,
        outcome: &str,
    ) -> Result<bool, DbError> {
        let table = self.table();
        let sql = format!(
            "UPDATE {table} SET \
               \"endedAt\" = $2, \"durationMs\" = $3, \"contextTokensUsed\" = $4, \
               \"compressed\" = $5, \"outcome\" = $6 \
             WHERE \"requestId\" = $1"
        );
        let result = sqlx::query(&sql)
            .bind(request_id)
            .bind(datetime::now_utc())
            .bind(duration_ms)
            .bind(context_tokens_used)
            .bind(compressed)
            .bind(outcome)
            .execute(self.db.pool())
            .await?;
        Ok(result.rows_affected() > 0)
    }

    /// Rows that ended at/after `since`, newest first, capped at 200 like
    /// `SessionRunService.recentOutcomes`. The caller keeps the first outcome
    /// per session.
    pub async fn recent_outcomes(
        &self,
        user_id: &str,
        since: NaiveDateTime,
    ) -> Result<Vec<SessionOutcome>, DbError> {
        let sql = format!(
            "SELECT \"sessionId\" AS session_id, \"outcome\" AS outcome \
             FROM {} \
             WHERE \"userId\" = $1 AND \"endedAt\" >= $2 AND \"outcome\" IS NOT NULL \
             ORDER BY \"endedAt\" DESC, \"startedAt\" DESC \
             LIMIT 200",
            self.table()
        );
        Ok(sqlx::query_as::<_, SessionOutcome>(&sql)
            .bind(user_id)
            .bind(since)
            .fetch_all(self.db.pool())
            .await?)
    }
}

fn push_optional<'qb, 'args: 'qb, Sep>(
    assignments: &mut sqlx::query_builder::Separated<'qb, 'args, Postgres, Sep>,
    prefix: &'static str,
    value: Option<Option<String>>,
) where
    Sep: std::fmt::Display,
{
    if let Some(value) = value {
        assignments.push(prefix).push_bind_unseparated(value);
    }
}

fn blank_to_none(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.trim().is_empty())
}

fn insert_session_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"userId\", \"title\", \"archived\", \"activeModelId\", \"reasoningEffort\", \
          \"gitBranch\", \"gitRemote\", \"boundWorkflowTemplateId\", \"remoteTargetId\", \
          \"workspaceId\", \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, NULL, NULL, $5, $6, NULL, NULL, $7, $8, $9) \
         RETURNING {SESSION_COLUMNS}"
    )
}

fn upsert_memory_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"sessionId\", \"userId\", \"llmMessages\", \"uiMessages\", \"checkpoint\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6) \
         ON CONFLICT (\"sessionId\") DO UPDATE SET \
           \"userId\" = EXCLUDED.\"userId\", \
           \"llmMessages\" = EXCLUDED.\"llmMessages\", \
           \"uiMessages\" = EXCLUDED.\"uiMessages\", \
           \"checkpoint\" = EXCLUDED.\"checkpoint\", \
           \"updatedAt\" = EXCLUDED.\"updatedAt\" \
         RETURNING {MEMORY_COLUMNS}"
    )
}

fn insert_run_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"sessionId\", \"userId\", \"requestId\", \"startedAt\", \"contextLimit\") \
         VALUES ($1, $2, $3, $4, $5, $6) \
         RETURNING {RUN_COLUMNS}"
    )
}

/// Validate a `waw` table placeholder before SQL is built (used by callers
/// that accept a table name dynamically; the repository constants are
/// already valid).
pub fn validate_table(name: &str) -> Result<(), DbError> {
    schema::validate_identifier(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_insert_supplies_updated_at_and_created_at() {
        let sql = insert_session_sql("\"waw\".\"waw_sessions\"");
        assert!(sql.contains("\"createdAt\""));
        assert!(sql.contains("\"updatedAt\""));
        assert!(sql.contains("\"workspaceId\""));
        assert!(sql.contains("RETURNING"));
    }

    #[test]
    fn memory_upsert_supplies_updated_at() {
        let sql = upsert_memory_sql("\"waw\".\"waw_session_memory\"");
        assert!(sql.contains("ON CONFLICT (\"sessionId\")"));
        assert!(sql.contains("\"updatedAt\" = EXCLUDED.\"updatedAt\""));
        assert!(sql.contains("\"llmMessages\""));
        assert!(sql.contains("\"uiMessages\""));
        assert!(sql.contains("\"checkpoint\""));
    }

    #[test]
    fn run_insert_supplies_started_at() {
        let sql = insert_run_sql("\"waw\".\"waw_session_runs\"");
        assert!(sql.contains("\"startedAt\""));
        assert!(sql.contains("\"requestId\""));
        assert!(sql.contains("\"contextLimit\""));
    }

    #[test]
    fn blank_session_meta_values_clear_the_column() {
        assert_eq!(blank_to_none(Some(String::new())), None);
        assert_eq!(blank_to_none(Some("   ".to_owned())), None);
        assert_eq!(
            blank_to_none(Some("ws-1".to_owned())),
            Some("ws-1".to_owned())
        );
        assert_eq!(blank_to_none(None), None);
    }

    #[test]
    fn memory_defaults_are_empty_arrays_and_null_checkpoint() {
        let input = SessionMemoryUpsert::empty("s1234567890", "user");
        assert_eq!(input.llm_messages, serde_json::json!([]));
        assert_eq!(input.ui_messages, serde_json::json!([]));
        assert_eq!(input.checkpoint, None);
    }
}
