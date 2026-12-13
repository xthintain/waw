//! LLM Hub repositories: providers, models, and the global settings row.
//!
//! Mirrors `PrismaLlmHubRepository` in `services/agent-service`:
//! providers/models are listed by `createdAt` ascending; the settings row is a
//! `"global"` singleton; deleting a provider cascades to its models and, when
//! the active model disappeared, the earliest remaining model becomes active.
//!
//! `supportedReasoningEfforts` is a nullable `TEXT[]` in Prisma's DDL (the
//! column has a default but no `NOT NULL`), so reads coalesce it to an empty
//! array instead of failing to decode a legacy row.

use chrono::NaiveDateTime;
use serde_json::Value;
use sqlx::postgres::Postgres;
use sqlx::Executor;

use crate::datetime;
use crate::db::Db;
use crate::error::DbError;

const PROVIDERS: &str = "waw_llm_providers";
const MODELS: &str = "waw_llm_models";
const SETTINGS: &str = "waw_llm_hub_settings";

const PROVIDER_COLUMNS: &str = r#""id", "name", "presetId", "baseUrl", "apiKey", "wireFormat", "authStrategy", "temperature", "websiteUrl", "category", "dsmlCompat", "createdAt", "updatedAt""#;

const MODEL_COLUMNS: &str = r#""id", "providerId", "modelId", "label", "enabled", "capabilities", "contextTokens", "compressThresholdTokens", "maxOutputTokens", "reasoningEnabled", "reasoningDialect", COALESCE("supportedReasoningEfforts", ARRAY[]::TEXT[]) AS "supportedReasoningEfforts", "defaultReasoningEffort", "reasoningEffortMap", "createdAt", "updatedAt""#;

const SETTINGS_COLUMNS: &str = r#""id", "activeModelId", "updatedAt""#;

/// A row from `waw.waw_llm_providers`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LlmProviderRow {
    pub id: String,
    pub name: String,
    #[sqlx(rename = "presetId")]
    pub preset_id: Option<String>,
    #[sqlx(rename = "baseUrl")]
    pub base_url: String,
    #[sqlx(rename = "apiKey")]
    pub api_key: Option<String>,
    #[sqlx(rename = "wireFormat")]
    pub wire_format: String,
    #[sqlx(rename = "authStrategy")]
    pub auth_strategy: String,
    pub temperature: f64,
    #[sqlx(rename = "websiteUrl")]
    pub website_url: Option<String>,
    pub category: Option<String>,
    /// Present in the Prisma datamodel even though the Node repository does
    /// not map it yet; the column must still round-trip.
    #[sqlx(rename = "dsmlCompat")]
    pub dsml_compat: bool,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Full-row input for [`LlmHubRepository::upsert_provider`].
#[derive(Debug, Clone)]
pub struct LlmProviderRecord {
    pub id: String,
    pub name: String,
    pub preset_id: Option<String>,
    pub base_url: String,
    pub api_key: Option<String>,
    pub wire_format: String,
    pub auth_strategy: String,
    pub temperature: f64,
    pub website_url: Option<String>,
    pub category: Option<String>,
    pub dsml_compat: bool,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

/// A row from `waw.waw_llm_models`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LlmModelRow {
    pub id: String,
    #[sqlx(rename = "providerId")]
    pub provider_id: String,
    #[sqlx(rename = "modelId")]
    pub model_id: String,
    pub label: Option<String>,
    pub enabled: bool,
    pub capabilities: Option<Value>,
    #[sqlx(rename = "contextTokens")]
    pub context_tokens: i32,
    #[sqlx(rename = "compressThresholdTokens")]
    pub compress_threshold_tokens: i32,
    #[sqlx(rename = "maxOutputTokens")]
    pub max_output_tokens: i32,
    #[sqlx(rename = "reasoningEnabled")]
    pub reasoning_enabled: bool,
    #[sqlx(rename = "reasoningDialect")]
    pub reasoning_dialect: String,
    #[sqlx(rename = "supportedReasoningEfforts")]
    pub supported_reasoning_efforts: Vec<String>,
    #[sqlx(rename = "defaultReasoningEffort")]
    pub default_reasoning_effort: String,
    #[sqlx(rename = "reasoningEffortMap")]
    pub reasoning_effort_map: Option<Value>,
    #[sqlx(rename = "createdAt")]
    pub created_at: NaiveDateTime,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// Full-row input for [`LlmHubRepository::upsert_model`].
#[derive(Debug, Clone)]
pub struct LlmModelRecord {
    pub id: String,
    pub provider_id: String,
    pub model_id: String,
    pub label: Option<String>,
    pub enabled: bool,
    pub capabilities: Option<Value>,
    pub context_tokens: i32,
    pub compress_threshold_tokens: i32,
    pub max_output_tokens: i32,
    pub reasoning_enabled: bool,
    pub reasoning_dialect: String,
    pub supported_reasoning_efforts: Vec<String>,
    pub default_reasoning_effort: String,
    pub reasoning_effort_map: Option<Value>,
    pub created_at: NaiveDateTime,
    pub updated_at: NaiveDateTime,
}

/// A row from `waw.waw_llm_hub_settings`.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct LlmHubSettingsRow {
    pub id: String,
    #[sqlx(rename = "activeModelId")]
    pub active_model_id: Option<String>,
    #[sqlx(rename = "updatedAt")]
    pub updated_at: NaiveDateTime,
}

/// The three pieces `PrismaLlmHubRepository.load()` returns together.
#[derive(Debug, Clone)]
pub struct LlmHubSnapshot {
    pub settings: LlmHubSettingsRow,
    pub providers: Vec<LlmProviderRow>,
    pub models: Vec<LlmModelRow>,
}

/// Repository for the three LLM Hub tables.
#[derive(Clone)]
pub struct LlmHubRepository {
    db: Db,
}

impl LlmHubRepository {
    /// Create the repository around a connected [`Db`].
    pub fn new(db: Db) -> Self {
        Self { db }
    }

    fn providers_table(&self) -> String {
        self.db.waw_table(PROVIDERS)
    }

    fn models_table(&self) -> String {
        self.db.waw_table(MODELS)
    }

    fn settings_table(&self) -> String {
        self.db.waw_table(SETTINGS)
    }

    /// Ensure the singleton settings row exists and return it.
    pub async fn settings(&self) -> Result<LlmHubSettingsRow, DbError> {
        ensure_settings(self.db.pool(), &self.settings_table(), datetime::now_utc()).await
    }

    /// Settings + providers + models in one read, matching the Node load path.
    pub async fn load(&self) -> Result<LlmHubSnapshot, DbError> {
        let settings = self.settings().await?;
        let provider_sql = format!(
            "SELECT {PROVIDER_COLUMNS} FROM {} ORDER BY \"createdAt\" ASC",
            self.providers_table()
        );
        let providers = sqlx::query_as::<_, LlmProviderRow>(&provider_sql)
            .fetch_all(self.db.pool())
            .await?;
        let model_sql = format!(
            "SELECT {MODEL_COLUMNS} FROM {} ORDER BY \"createdAt\" ASC",
            self.models_table()
        );
        let models = sqlx::query_as::<_, LlmModelRow>(&model_sql)
            .fetch_all(self.db.pool())
            .await?;
        Ok(LlmHubSnapshot {
            settings,
            providers,
            models,
        })
    }

    /// Insert or replace a provider (the id is the conflict key; `createdAt`
    /// is preserved on update, exactly like Prisma's upsert).
    pub async fn upsert_provider(
        &self,
        record: &LlmProviderRecord,
    ) -> Result<LlmProviderRow, DbError> {
        let sql = upsert_provider_sql(&self.providers_table());
        let row = sqlx::query_as::<_, LlmProviderRow>(&sql)
            .bind(&record.id)
            .bind(&record.name)
            .bind(record.preset_id.as_deref())
            .bind(&record.base_url)
            .bind(record.api_key.as_deref())
            .bind(&record.wire_format)
            .bind(&record.auth_strategy)
            .bind(record.temperature)
            .bind(record.website_url.as_deref())
            .bind(record.category.as_deref())
            .bind(record.dsml_compat)
            .bind(record.created_at)
            .bind(record.updated_at)
            .fetch_one(self.db.pool())
            .await?;
        Ok(row)
    }

    /// Insert or replace a model. The unique key Prisma enforces is
    /// `(providerId, modelId)`; this method upserts by `id` and lets a
    /// duplicate pair surface as SQLSTATE 23505.
    pub async fn upsert_model(&self, record: &LlmModelRecord) -> Result<LlmModelRow, DbError> {
        let sql = upsert_model_sql(&self.models_table());
        let row = sqlx::query_as::<_, LlmModelRow>(&sql)
            .bind(&record.id)
            .bind(&record.provider_id)
            .bind(&record.model_id)
            .bind(record.label.as_deref())
            .bind(record.enabled)
            .bind(record.capabilities.as_ref())
            .bind(record.context_tokens)
            .bind(record.compress_threshold_tokens)
            .bind(record.max_output_tokens)
            .bind(record.reasoning_enabled)
            .bind(&record.reasoning_dialect)
            .bind(&record.supported_reasoning_efforts)
            .bind(&record.default_reasoning_effort)
            .bind(record.reasoning_effort_map.as_ref())
            .bind(record.created_at)
            .bind(record.updated_at)
            .fetch_one(self.db.pool())
            .await?;
        Ok(row)
    }

    /// Find a provider by id.
    pub async fn find_provider(&self, id: &str) -> Result<Option<LlmProviderRow>, DbError> {
        let sql = format!(
            "SELECT {PROVIDER_COLUMNS} FROM {} WHERE \"id\" = $1",
            self.providers_table()
        );
        Ok(sqlx::query_as::<_, LlmProviderRow>(&sql)
            .bind(id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Find a model by id.
    pub async fn find_model(&self, id: &str) -> Result<Option<LlmModelRow>, DbError> {
        let sql = format!(
            "SELECT {MODEL_COLUMNS} FROM {} WHERE \"id\" = $1",
            self.models_table()
        );
        Ok(sqlx::query_as::<_, LlmModelRow>(&sql)
            .bind(id)
            .fetch_optional(self.db.pool())
            .await?)
    }

    /// Models belonging to one provider, oldest first.
    pub async fn models_for_provider(
        &self,
        provider_id: &str,
    ) -> Result<Vec<LlmModelRow>, DbError> {
        let sql = format!(
            "SELECT {MODEL_COLUMNS} FROM {} WHERE \"providerId\" = $1 \
             ORDER BY \"createdAt\" ASC",
            self.models_table()
        );
        Ok(sqlx::query_as::<_, LlmModelRow>(&sql)
            .bind(provider_id)
            .fetch_all(self.db.pool())
            .await?)
    }

    /// Delete a provider (models cascade) and repair `activeModelId` when it
    /// pointed at one of that provider's models. Returns `false` when the
    /// provider did not exist.
    pub async fn remove_provider(&self, id: &str) -> Result<bool, DbError> {
        let providers = self.providers_table();
        let models = self.models_table();
        let settings = self.settings_table();
        let now = datetime::now_utc();
        let id = id.to_owned();
        self.db
            .with_transaction(move |tx| {
                Box::pin(async move {
                    let current = ensure_settings(&mut **tx, &settings, now).await?;
                    let model_ids: Vec<String> = sqlx::query_scalar(&format!(
                        "SELECT \"id\" FROM {models} WHERE \"providerId\" = $1"
                    ))
                    .bind(&id)
                    .fetch_all(&mut **tx)
                    .await?;
                    let deleted =
                        sqlx::query(&format!("DELETE FROM {providers} WHERE \"id\" = $1"))
                            .bind(&id)
                            .execute(&mut **tx)
                            .await?
                            .rows_affected()
                            > 0;
                    if !deleted {
                        return Ok(false);
                    }
                    let active_removed = current
                        .active_model_id
                        .as_ref()
                        .is_some_and(|active| model_ids.contains(active));
                    if active_removed {
                        let next: Option<String> = sqlx::query_scalar(&format!(
                            "SELECT \"id\" FROM {models} ORDER BY \"createdAt\" ASC LIMIT 1"
                        ))
                        .fetch_optional(&mut **tx)
                        .await?;
                        sqlx::query(&set_active_sql(&settings))
                            .bind(next.as_deref())
                            .bind(now)
                            .execute(&mut **tx)
                            .await?;
                    }
                    Ok(true)
                })
            })
            .await
    }

    /// Delete a model and repair `activeModelId` when it pointed at this row.
    pub async fn remove_model(&self, id: &str) -> Result<bool, DbError> {
        let models = self.models_table();
        let settings = self.settings_table();
        let now = datetime::now_utc();
        let id = id.to_owned();
        self.db
            .with_transaction(move |tx| {
                Box::pin(async move {
                    let current = ensure_settings(&mut **tx, &settings, now).await?;
                    let deleted = sqlx::query(&format!("DELETE FROM {models} WHERE \"id\" = $1"))
                        .bind(&id)
                        .execute(&mut **tx)
                        .await?
                        .rows_affected()
                        > 0;
                    if !deleted {
                        return Ok(false);
                    }
                    if current.active_model_id.as_deref() == Some(id.as_str()) {
                        let next: Option<String> = sqlx::query_scalar(&format!(
                            "SELECT \"id\" FROM {models} ORDER BY \"createdAt\" ASC LIMIT 1"
                        ))
                        .fetch_optional(&mut **tx)
                        .await?;
                        sqlx::query(&set_active_sql(&settings))
                            .bind(next.as_deref())
                            .bind(now)
                            .execute(&mut **tx)
                            .await?;
                    }
                    Ok(true)
                })
            })
            .await
    }

    /// Set (or clear) the globally active model.
    pub async fn set_active_model(&self, id: Option<&str>) -> Result<(), DbError> {
        let sql = set_active_sql(&self.settings_table());
        sqlx::query(&sql)
            .bind(id)
            .bind(datetime::now_utc())
            .execute(self.db.pool())
            .await?;
        Ok(())
    }

    /// The globally active model id, if any.
    pub async fn active_model_id(&self) -> Result<Option<String>, DbError> {
        Ok(self.settings().await?.active_model_id)
    }
}

async fn ensure_settings<'e, E>(
    executor: E,
    settings_table: &str,
    now: NaiveDateTime,
) -> Result<LlmHubSettingsRow, DbError>
where
    E: Executor<'e, Database = Postgres>,
{
    // Prisma's `upsert({update: {}})` keeps an existing row untouched. The
    // no-op `DO UPDATE` lets a single statement return the incumbent row.
    let sql = format!(
        "INSERT INTO {settings_table} (\"id\", \"updatedAt\") VALUES ('global', $1) \
         ON CONFLICT (\"id\") DO UPDATE SET \"id\" = EXCLUDED.\"id\" \
         RETURNING {SETTINGS_COLUMNS}"
    );
    Ok(sqlx::query_as::<_, LlmHubSettingsRow>(&sql)
        .bind(now)
        .fetch_one(executor)
        .await?)
}

fn set_active_sql(settings_table: &str) -> String {
    format!(
        "INSERT INTO {settings_table} (\"id\", \"activeModelId\", \"updatedAt\") \
         VALUES ('global', $1, $2) \
         ON CONFLICT (\"id\") DO UPDATE SET \
           \"activeModelId\" = EXCLUDED.\"activeModelId\", \
           \"updatedAt\" = EXCLUDED.\"updatedAt\""
    )
}

fn upsert_provider_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"name\", \"presetId\", \"baseUrl\", \"apiKey\", \"wireFormat\", \
          \"authStrategy\", \"temperature\", \"websiteUrl\", \"category\", \"dsmlCompat\", \
          \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) \
         ON CONFLICT (\"id\") DO UPDATE SET \
           \"name\" = EXCLUDED.\"name\", \
           \"presetId\" = EXCLUDED.\"presetId\", \
           \"baseUrl\" = EXCLUDED.\"baseUrl\", \
           \"apiKey\" = EXCLUDED.\"apiKey\", \
           \"wireFormat\" = EXCLUDED.\"wireFormat\", \
           \"authStrategy\" = EXCLUDED.\"authStrategy\", \
           \"temperature\" = EXCLUDED.\"temperature\", \
           \"websiteUrl\" = EXCLUDED.\"websiteUrl\", \
           \"category\" = EXCLUDED.\"category\", \
           \"dsmlCompat\" = EXCLUDED.\"dsmlCompat\", \
           \"updatedAt\" = EXCLUDED.\"updatedAt\" \
         RETURNING {PROVIDER_COLUMNS}"
    )
}

fn upsert_model_sql(table: &str) -> String {
    format!(
        "INSERT INTO {table} \
         (\"id\", \"providerId\", \"modelId\", \"label\", \"enabled\", \"capabilities\", \
          \"contextTokens\", \"compressThresholdTokens\", \"maxOutputTokens\", \
          \"reasoningEnabled\", \"reasoningDialect\", \"supportedReasoningEfforts\", \
          \"defaultReasoningEffort\", \"reasoningEffortMap\", \"createdAt\", \"updatedAt\") \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) \
         ON CONFLICT (\"id\") DO UPDATE SET \
           \"modelId\" = EXCLUDED.\"modelId\", \
           \"label\" = EXCLUDED.\"label\", \
           \"enabled\" = EXCLUDED.\"enabled\", \
           \"capabilities\" = EXCLUDED.\"capabilities\", \
           \"contextTokens\" = EXCLUDED.\"contextTokens\", \
           \"compressThresholdTokens\" = EXCLUDED.\"compressThresholdTokens\", \
           \"maxOutputTokens\" = EXCLUDED.\"maxOutputTokens\", \
           \"reasoningEnabled\" = EXCLUDED.\"reasoningEnabled\", \
           \"reasoningDialect\" = EXCLUDED.\"reasoningDialect\", \
           \"supportedReasoningEfforts\" = EXCLUDED.\"supportedReasoningEfforts\", \
           \"defaultReasoningEffort\" = EXCLUDED.\"defaultReasoningEffort\", \
           \"reasoningEffortMap\" = EXCLUDED.\"reasoningEffortMap\", \
           \"updatedAt\" = EXCLUDED.\"updatedAt\" \
         RETURNING {MODEL_COLUMNS}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_upsert_freezes_column_names_and_updated_at() {
        let sql = upsert_provider_sql("\"waw\".\"waw_llm_providers\"");
        for column in [
            "\"presetId\"",
            "\"baseUrl\"",
            "\"apiKey\"",
            "\"wireFormat\"",
            "\"authStrategy\"",
            "\"temperature\"",
            "\"websiteUrl\"",
            "\"category\"",
            "\"dsmlCompat\"",
            "\"updatedAt\"",
        ] {
            assert!(sql.contains(column), "missing {column}");
        }
        assert!(sql.contains("ON CONFLICT (\"id\") DO UPDATE"));
    }

    #[test]
    fn model_upsert_freezes_column_names_and_updated_at() {
        let sql = upsert_model_sql("\"waw\".\"waw_llm_models\"");
        for column in [
            "\"providerId\"",
            "\"modelId\"",
            "\"capabilities\"",
            "\"contextTokens\"",
            "\"compressThresholdTokens\"",
            "\"maxOutputTokens\"",
            "\"reasoningDialect\"",
            "\"supportedReasoningEfforts\"",
            "\"defaultReasoningEffort\"",
            "\"reasoningEffortMap\"",
            "\"updatedAt\"",
        ] {
            assert!(sql.contains(column), "missing {column}");
        }
    }

    #[test]
    fn settings_upsert_uses_global_singleton() {
        let sql = set_active_sql("\"waw\".\"waw_llm_hub_settings\"");
        assert!(sql.contains("VALUES ('global', $1, $2)"));
        assert!(sql.contains("\"activeModelId\""));
        assert!(sql.contains("\"updatedAt\" = EXCLUDED.\"updatedAt\""));
    }

    #[test]
    fn model_select_coalesces_nullable_text_array() {
        assert!(MODEL_COLUMNS.contains("COALESCE(\"supportedReasoningEfforts\""));
        assert!(MODEL_COLUMNS.contains("ARRAY[]::TEXT[]"));
    }
}
