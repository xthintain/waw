//! Axum router, JWT middleware, and Phase 3 session/tool endpoints.

use std::sync::Arc;

use axum::extract::{Path, Query, Request, State};
use axum::http::{header, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Extension, Json, Router};
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use waw_auth::{JwtCodec, JwtVerifyError, TokenType};
use waw_contracts::session::Session;
use waw_contracts::tools::{ToolCatalogEntry, ToolDefinition};
use waw_contracts::{LlmMessage, LlmReasoningEffort, LlmUserContent, LlmUserContentPart};
use waw_db::repos::llm_hub::LlmHubRepository;
use waw_db::repos::sessions::{
    CreateSessionInput, SessionMetaPatch, SessionRepository, SessionRow,
};
use waw_db::repos::workspace::{
    CreateWorkspaceProject, WorkspaceProjectPatch, WorkspaceProjectRepository, WorkspaceProjectRow,
    WorkspaceSettingsRepository,
};
use waw_db::{format_prisma_datetime, DbError};
use waw_runtime::ConversationMemory;

use crate::agent::AgentRuntime;
use crate::catalog::ToolCatalog;

/// Shared service state. DB-backed fields stay optional so tests can exercise
/// auth/tools without a live PostgreSQL.
#[derive(Clone)]
pub struct AgentServiceState {
    pub jwt: JwtCodec,
    pub catalog: Arc<ToolCatalog>,
    pub sessions: Option<SessionRepository>,
    pub memory: Option<ConversationMemory>,
    pub llm_hub: Option<LlmHubRepository>,
    pub workspace_settings: Option<WorkspaceSettingsRepository>,
    pub projects: Option<WorkspaceProjectRepository>,
    pub agent: Option<Arc<AgentRuntime>>,
}

impl AgentServiceState {
    /// Production state.
    pub fn new(
        jwt: JwtCodec,
        catalog: ToolCatalog,
        sessions: SessionRepository,
        memory: ConversationMemory,
        llm_hub: LlmHubRepository,
        workspace_settings: WorkspaceSettingsRepository,
        projects: WorkspaceProjectRepository,
    ) -> Self {
        Self {
            jwt,
            catalog: Arc::new(catalog),
            sessions: Some(sessions),
            memory: Some(memory),
            llm_hub: Some(llm_hub),
            workspace_settings: Some(workspace_settings),
            projects: Some(projects),
            agent: None,
        }
    }
}

/// Request id propagated from the gateway (`x-request-id`) or generated here.
#[derive(Debug, Clone)]
pub struct RequestId(pub String);

/// Verified access-token identity.
#[derive(Debug, Clone)]
pub struct AuthenticatedUser {
    pub sub: String,
    pub email: String,
}

/// Build the HTTP router.
pub fn router(state: AgentServiceState) -> Router {
    let protected = Router::new()
        .route("/agents", get(list_agents))
        .route("/tools", get(list_tools))
        .route("/tools/catalog", get(list_tool_catalog))
        .route(
            "/sessions",
            get(list_sessions)
                .post(create_session)
                .delete(clear_sessions),
        )
        .route("/sessions/running", get(running_sessions))
        .route(
            "/sessions/{id}",
            delete(delete_session).patch(update_session),
        )
        .route("/sessions/{id}/archive", post(archive_session))
        .route("/sessions/{id}/unarchive", post(unarchive_session))
        .route("/sessions/{id}/context", get(session_context))
        .route(
            "/settings",
            get(get_workspace_settings).put(update_workspace_settings),
        )
        .route("/workspaces", get(list_workspaces).post(create_workspace))
        .route("/workspaces/browse", get(browse_workspace_directories))
        .route(
            "/workspaces/directories",
            axum::routing::post(create_workspace_directory),
        )
        .route(
            "/workspaces/{id}",
            get(get_workspace)
                .patch(update_workspace)
                .delete(delete_workspace),
        )
        .route("/workspaces/{id}/sessions", post(create_workspace_session))
        .route("/llm-hub", get(llm_hub_snapshot))
        .route("/remote-targets", get(list_remote_targets))
        .route("/plugin-hub", get(list_plugins))
        .route(
            "/plugin-hub/refresh-slots",
            axum::routing::post(refresh_plugins),
        )
        .route("/sessions/{id}/schedules", get(session_schedules))
        .route(
            "/sessions/{id}/schedules/{job_id}",
            axum::routing::delete(cancel_schedule),
        )
        .route_layer(middleware::from_fn_with_state(state.clone(), require_auth));

    Router::new()
        .route("/health", get(health))
        .route("/client-logs", axum::routing::post(accept_client_logs))
        .route("/agent", get(crate::ws::agent_socket))
        .merge(protected)
        .layer(middleware::from_fn(request_id_middleware))
        .with_state(state)
}

async fn request_id_middleware(mut request: Request, next: Next) -> Response {
    let id = request
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    request.extensions_mut().insert(RequestId(id));
    next.run(request).await
}

async fn require_auth(
    State(state): State<AgentServiceState>,
    mut request: Request,
    next: Next,
) -> Response {
    let request_id = current_request_id(&request);
    let Some(header) = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "missing bearer token",
            &request_id,
        );
    };
    let Some(token) = header.strip_prefix("Bearer ") else {
        return error_response(
            StatusCode::UNAUTHORIZED,
            "missing bearer token",
            &request_id,
        );
    };
    match state
        .jwt
        .verify(token, TokenType::Access, Utc::now().timestamp())
    {
        Ok(payload) => {
            request.extensions_mut().insert(AuthenticatedUser {
                sub: payload.sub,
                email: payload.email,
            });
            next.run(request).await
        }
        Err(error) => error_response(
            StatusCode::UNAUTHORIZED,
            &auth_error_message(&error),
            &request_id,
        ),
    }
}

fn auth_error_message(error: &JwtVerifyError) -> String {
    error.message()
}

fn current_request_id(request: &Request) -> String {
    request
        .extensions()
        .get::<RequestId>()
        .map(|id| id.0.clone())
        .unwrap_or_else(|| "unknown".to_owned())
}

/// Nest exception envelope: `{ statusCode, message, requestId }`.
#[derive(Debug, Serialize)]
struct ErrorEnvelope {
    #[serde(rename = "statusCode")]
    status_code: u16,
    message: String,
    #[serde(rename = "requestId")]
    request_id: String,
}

fn error_response(status: StatusCode, message: &str, request_id: &str) -> Response {
    (
        status,
        Json(ErrorEnvelope {
            status_code: status.as_u16(),
            message: message.to_owned(),
            request_id: request_id.to_owned(),
        }),
    )
        .into_response()
}

#[derive(Debug, Serialize)]
struct HealthBody {
    status: &'static str,
    #[serde(rename = "requestId")]
    request_id: String,
    service: &'static str,
}

async fn health(Extension(id): Extension<RequestId>) -> Json<HealthBody> {
    Json(HealthBody {
        status: "ok",
        request_id: id.0,
        service: "agent-service",
    })
}

async fn list_tools(State(state): State<AgentServiceState>) -> Json<Vec<ToolDefinition>> {
    Json(state.catalog.definitions().to_vec())
}

async fn list_tool_catalog(State(state): State<AgentServiceState>) -> Json<Vec<ToolCatalogEntry>> {
    Json(state.catalog.entries().to_vec())
}

async fn list_agents(State(state): State<AgentServiceState>) -> Json<Value> {
    let (name, model) = active_profile(&state).await;
    let tools: Vec<&str> = state
        .catalog
        .definitions()
        .iter()
        .map(|definition| definition.name.as_str())
        .collect();
    Json(json!([{
        "id": "default",
        "userId": "system",
        "name": name,
        "model": model,
        "tools": tools,
        "createdAt": "2026-01-01T00:00:00.000Z"
    }]))
}

async fn ensure_default_workspace(state: &AgentServiceState, user_id: &str) -> Option<String> {
    if std::env::var("WAW_MULTI_WORKSPACE").as_deref() == Ok("0") {
        return None;
    }
    let settings = state.workspace_settings.as_ref()?;
    let projects = state.projects.as_ref()?;
    let root = match settings.get_global().await {
        Ok(Some(row)) if !row.workspace_root.trim().is_empty() => row.workspace_root,
        Ok(_) => std::env::var("WORKSPACE_ROOT")
            .ok()
            .filter(|root| !root.trim().is_empty())
            .or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|path| path.display().to_string())
            })?,
        Err(error) => {
            tracing::warn!(
                event = "agent_service.workspace.settings_failed",
                error = %error,
                "cannot bootstrap default workspace"
            );
            return None;
        }
    };
    let rows = match projects.list(user_id, false).await {
        Ok(rows) => rows,
        Err(error) => {
            tracing::warn!(
                event = "agent_service.workspace.list_failed",
                error = %error,
                "cannot bootstrap default workspace"
            );
            return None;
        }
    };
    if let Some(project) = rows
        .iter()
        .find(|project| project.name == "默认工作区")
        .or_else(|| rows.first())
    {
        return Some(project.id.clone());
    }
    match projects
        .create(CreateWorkspaceProject {
            user_id: user_id.to_owned(),
            name: "默认工作区".to_owned(),
            primary_root: root.trim().to_owned(),
            extra_roots: Vec::new(),
            remote_target_id: None,
        })
        .await
    {
        Ok(project) => Some(project.id),
        Err(error) => {
            tracing::warn!(
                event = "agent_service.workspace.create_failed",
                error = %error,
                "cannot bootstrap default workspace"
            );
            None
        }
    }
}

async fn active_profile(state: &AgentServiceState) -> (String, String) {
    if let Some(hub) = &state.llm_hub {
        match hub.load().await {
            Ok(snapshot) => {
                if let Some(active_id) = snapshot.settings.active_model_id.as_deref() {
                    let model = snapshot.models.iter().find(|model| model.id == active_id);
                    if let Some(model) = model {
                        let provider = snapshot
                            .providers
                            .iter()
                            .find(|provider| provider.id == model.provider_id);
                        if let Some(provider) = provider {
                            return (provider.name.clone(), model.model_id.clone());
                        }
                    }
                }
            }
            Err(error) => {
                tracing::warn!(
                    event = "agent_service.llm_hub.load_failed",
                    error = %error,
                    "falling back to stub agent profile"
                );
            }
        }
    }
    let default_model =
        std::env::var("LLM_DEFAULT_MODEL").unwrap_or_else(|_| "gpt-4o-mini".to_owned());
    let model = if std::env::var("LLM_API_KEY").is_ok_and(|key| !key.is_empty()) {
        default_model
    } else {
        format!("stub({default_model})")
    };
    ("Default Agent".to_owned(), model)
}

#[derive(Debug, Deserialize, Default)]
struct ListSessionsQuery {
    #[serde(rename = "includeArchived")]
    include_archived: Option<String>,
}

async fn list_sessions(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Query(query): Query<ListSessionsQuery>,
) -> Response {
    let request_id = id.0;
    let _ = ensure_default_workspace(&state, &user.sub).await;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    let include_archived = matches!(query.include_archived.as_deref(), Some("1") | Some("true"));
    match sessions.list(&user.sub, include_archived).await {
        Ok(rows) => Json(rows.iter().map(to_session).collect::<Vec<_>>()).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn running_sessions(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
) -> Json<Value> {
    let mut outcomes = Map::new();
    if let Some(sessions) = state.sessions.as_ref() {
        let since = Utc::now().naive_utc() - Duration::minutes(30);
        if let Ok(rows) = sessions.runs().recent_outcomes(&user.sub, since).await {
            for row in rows {
                if row.outcome == "done" || row.outcome == "interrupted" {
                    outcomes
                        .entry(row.session_id)
                        .or_insert_with(|| Value::String(row.outcome));
                }
            }
        }
    }
    Json(json!({"sessionIds": [], "outcomes": outcomes}))
}

fn nullable_patch(value: Option<Value>) -> Option<Option<String>> {
    match value {
        None => None,
        Some(Value::Null) => Some(None),
        Some(Value::String(text)) => Some(Some(text)),
        Some(_) => None,
    }
}

async fn update_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
    body: Option<Json<Map<String, Value>>>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    let Some(Json(body)) = body else {
        return error_response(StatusCode::BAD_REQUEST, "invalid body", &request_id);
    };
    let patch = SessionMetaPatch {
        active_model_id: nullable_patch(body.get("activeModelId").cloned()),
        reasoning_effort: nullable_patch(body.get("reasoningEffort").cloned()),
        git_branch: nullable_patch(body.get("gitBranch").cloned()),
        git_remote: nullable_patch(body.get("gitRemote").cloned()),
        bound_workflow_template_id: nullable_patch(body.get("boundWorkflowTemplateId").cloned()),
        remote_target_id: nullable_patch(body.get("remoteTargetId").cloned()),
        workspace_id: nullable_patch(body.get("workspaceId").cloned()),
    };
    match sessions.update_meta(&user.sub, &session_id, patch).await {
        Ok(Some(row)) => Json(to_session(&row)).into_response(),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "session not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn archive_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
) -> Response {
    set_session_archived(&state, &user.sub, &session_id, true, &id.0).await
}

async fn unarchive_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
) -> Response {
    set_session_archived(&state, &user.sub, &session_id, false, &id.0).await
}

async fn set_session_archived(
    state: &AgentServiceState,
    user_id: &str,
    session_id: &str,
    archived: bool,
    request_id: &str,
) -> Response {
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            request_id,
        );
    };
    match sessions.set_archived(user_id, session_id, archived).await {
        Ok(Some(row)) => (StatusCode::CREATED, Json(to_session(&row))).into_response(),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "session not found", request_id),
        Err(error) => db_error_response(error, request_id),
    }
}

#[derive(Debug, Serialize)]
struct ContextBody {
    #[serde(rename = "usedTokens")]
    used_tokens: u64,
    #[serde(rename = "limitTokens")]
    limit_tokens: u64,
    #[serde(rename = "thresholdTokens")]
    threshold_tokens: u64,
    compressed: bool,
    #[serde(rename = "wouldCompress")]
    would_compress: bool,
    running: bool,
    #[serde(rename = "startedAt", skip_serializing_if = "Option::is_none")]
    started_at: Option<String>,
}

async fn session_context(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    let row = match sessions.get(&user.sub, &session_id).await {
        Ok(Some(row)) => row,
        Ok(None) => return error_response(StatusCode::NOT_FOUND, "session not found", &request_id),
        Err(error) => return db_error_response(error, &request_id),
    };
    let Some(memory) = state.memory.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "memory store unavailable",
            &request_id,
        );
    };
    let _ = memory.hydrate(&session_id, &user.sub).await;
    let messages = memory.get_llm_messages(&session_id, &user.sub);
    let (limit_tokens, threshold_tokens) = context_limits(&state, &row).await;
    let used_tokens = estimate_message_tokens(&messages);
    Json(ContextBody {
        used_tokens,
        limit_tokens,
        threshold_tokens,
        compressed: false,
        would_compress: used_tokens > threshold_tokens,
        running: false,
        started_at: None,
    })
    .into_response()
}

async fn session_schedules(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    match sessions.get(&user.sub, &session_id).await {
        Ok(Some(_)) => Json(json!({ "schedules": [] })).into_response(),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "session not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn cancel_schedule(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path((session_id, _job_id)): Path<(String, String)>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    match sessions.get(&user.sub, &session_id).await {
        Ok(Some(_)) => error_response(StatusCode::NOT_FOUND, "schedule not found", &request_id),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "session not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn get_workspace_settings(
    State(state): State<AgentServiceState>,
    Extension(id): Extension<RequestId>,
) -> Response {
    let request_id = id.0;
    let Some(settings) = state.workspace_settings.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "settings store unavailable",
            &request_id,
        );
    };
    match settings.get_global().await {
        Ok(Some(row)) => Json(settings_json(&row)).into_response(),
        Ok(None) => {
            let root = std::env::current_dir()
                .map(|path| path.display().to_string())
                .unwrap_or_else(|_| "/".to_owned());
            let policy = default_shell_policy();
            match settings.upsert_global(&root, &policy, None).await {
                Ok(row) => Json(settings_json(&row)).into_response(),
                Err(error) => db_error_response(error, &request_id),
            }
        }
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn update_workspace_settings(
    State(state): State<AgentServiceState>,
    Extension(id): Extension<RequestId>,
    Json(body): Json<Value>,
) -> Response {
    let request_id = id.0;
    let Some(settings) = state.workspace_settings.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "settings store unavailable",
            &request_id,
        );
    };
    let current = match settings.get_global().await {
        Ok(Some(row)) => row,
        Ok(None) => {
            let root = std::env::current_dir()
                .map(|path| path.display().to_string())
                .unwrap_or_else(|_| "/".to_owned());
            match settings
                .upsert_global(&root, &default_shell_policy(), None)
                .await
            {
                Ok(row) => row,
                Err(error) => return db_error_response(error, &request_id),
            }
        }
        Err(error) => return db_error_response(error, &request_id),
    };
    let mut policy = current.shell_policy.clone();
    if let Some(shell) = body.get("shell").and_then(Value::as_object) {
        let mut object = policy.as_object().cloned().unwrap_or_default();
        for field in ["whitelist", "blacklist"] {
            if let Some(value) = shell.get(field) {
                let Some(items) = value.as_array() else {
                    let message = format!("shell.{field} must be a string array");
                    return error_response(StatusCode::BAD_REQUEST, &message, &request_id);
                };
                let normalized: Vec<String> = items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|item| !item.is_empty())
                    .map(str::to_owned)
                    .collect();
                object.insert(
                    field.to_owned(),
                    Value::Array(normalized.into_iter().map(Value::String).collect()),
                );
            }
        }
        if let Some(allow) = shell.get("allowCustomCwd").and_then(Value::as_bool) {
            object.insert("allowCustomCwd".to_owned(), Value::Bool(allow));
        }
        policy = Value::Object(object);
    }
    let root = match body.get("workspaceRoot").and_then(Value::as_str) {
        Some(root) if !root.trim().is_empty() => match normalize_root(root) {
            Some(root) => root,
            None => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    "workspaceRoot must be an absolute path",
                    &request_id,
                )
            }
        },
        Some(_) => {
            return error_response(
                StatusCode::BAD_REQUEST,
                "workspaceRoot is required",
                &request_id,
            )
        }
        None => current.workspace_root.clone(),
    };
    let proxy = if let Some(value) = body.get("shellProxy") {
        if value.is_null() {
            None
        } else {
            let mut object = current
                .shell_proxy
                .as_ref()
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            if let Some(url) = value.get("url").and_then(Value::as_str) {
                object.insert("url".to_owned(), Value::String(url.trim().to_owned()));
            }
            if let Some(no_proxy) = value.get("noProxy").and_then(Value::as_str) {
                object.insert(
                    "noProxy".to_owned(),
                    Value::String(no_proxy.trim().to_owned()),
                );
            }
            Some(Value::Object(object))
        }
    } else {
        current.shell_proxy.clone()
    };
    match settings.upsert_global(&root, &policy, proxy.as_ref()).await {
        Ok(row) => Json(settings_json(&row)).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

fn default_shell_policy() -> Value {
    serde_json::json!({
        "whitelist": [],
        "blacklist": [
            "sudo *", "sudo", "doas *", "doas", "rm -rf *", "rm -fr *", "rm -r *",
            "rm -R *", "mkfs*", "dd if=*", "dd of=*", "shutdown*", "reboot*",
            "poweroff*", "halt*", "init 0", "init 6", "history -c", ":(){ :|:& };:*"
        ],
        "allowCustomCwd": false,
    })
}

fn normalize_root(raw: &str) -> Option<String> {
    let path = std::path::Path::new(raw.trim());
    let path = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(path)
    };
    let mut normalized = std::path::PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    Some(normalized.display().to_string())
}

fn settings_json(row: &waw_db::repos::workspace::WorkspaceSettingsRow) -> Value {
    serde_json::json!({
        "workspaceRoot": row.workspace_root.clone(),
        "shell": row.shell_policy.clone(),
        "shellProxy": row.shell_proxy.clone().unwrap_or_else(|| serde_json::json!({})),
        "updatedAt": format_prisma_datetime(&row.updated_at),
    })
}

async fn list_workspaces(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
) -> Response {
    let request_id = id.0;
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    ensure_default_workspace(&state, &user.sub).await;
    match projects.list(&user.sub, false).await {
        Ok(rows) => Json(rows.iter().map(workspace_json).collect::<Vec<_>>()).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

fn workspace_json(row: &WorkspaceProjectRow) -> Value {
    serde_json::json!({
        "id": row.id,
        "userId": row.user_id,
        "name": row.name,
        "primaryRoot": row.primary_root,
        "extraRoots": row.extra_roots,
        "remoteTargetId": row.remote_target_id,
        "archived": row.archived,
        "createdAt": format_prisma_datetime(&row.created_at),
        "updatedAt": format_prisma_datetime(&row.updated_at),
        "sessionCount": row.session_count,
    })
}

async fn get_workspace(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(workspace_id): Path<String>,
) -> Response {
    let request_id = id.0;
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    match projects.get(&user.sub, &workspace_id).await {
        Ok(Some(row)) => Json(workspace_json(&row)).into_response(),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "workspace not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn create_workspace(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Json(body): Json<Value>,
) -> Response {
    let request_id = id.0;
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let primary_root = body
        .get("primaryRoot")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if name.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "name is required", &request_id);
    }
    if primary_root.is_empty() || !std::path::Path::new(&primary_root).is_absolute() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "primaryRoot must be an absolute path",
            &request_id,
        );
    }
    let extra_roots = string_array(body.get("extraRoots"));
    let remote_target_id = body
        .get("remoteTargetId")
        .and_then(Value::as_str)
        .map(str::to_owned);
    match projects
        .create(CreateWorkspaceProject {
            user_id: user.sub,
            name,
            primary_root,
            extra_roots,
            remote_target_id,
        })
        .await
    {
        Ok(row) => (StatusCode::CREATED, Json(workspace_json(&row))).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn update_workspace(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(workspace_id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let request_id = id.0;
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    let mut patch = WorkspaceProjectPatch::default();
    if let Some(name) = body.get("name").and_then(Value::as_str) {
        let name = name.trim();
        if name.is_empty() {
            return error_response(
                StatusCode::BAD_REQUEST,
                "name must not be empty",
                &request_id,
            );
        }
        patch.name = Some(name.to_owned());
    }
    if let Some(root) = body.get("primaryRoot").and_then(Value::as_str) {
        if !std::path::Path::new(root).is_absolute() {
            return error_response(
                StatusCode::BAD_REQUEST,
                "primaryRoot must be an absolute path",
                &request_id,
            );
        }
        patch.primary_root = Some(root.to_owned());
    }
    if body.get("extraRoots").is_some() {
        patch.extra_roots = Some(string_array(body.get("extraRoots")));
    }
    if let Some(value) = body.get("remoteTargetId") {
        patch.remote_target_id = Some(value.as_str().map(str::to_owned));
    }
    if let Some(archived) = body.get("archived").and_then(Value::as_bool) {
        patch.archived = Some(archived);
    }
    match projects.update(&user.sub, &workspace_id, patch).await {
        Ok(Some(row)) => Json(workspace_json(&row)).into_response(),
        Ok(None) => error_response(StatusCode::NOT_FOUND, "workspace not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn delete_workspace(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(workspace_id): Path<String>,
) -> Response {
    let request_id = id.0;
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    match projects.delete(&user.sub, &workspace_id).await {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => error_response(StatusCode::NOT_FOUND, "workspace not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn create_workspace_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(workspace_id): Path<String>,
    body: Option<Json<Value>>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    let Some(projects) = state.projects.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "workspace store unavailable",
            &request_id,
        );
    };
    match projects.get(&user.sub, &workspace_id).await {
        Ok(Some(project)) if !project.archived => {}
        Ok(_) => return error_response(StatusCode::NOT_FOUND, "workspace not found", &request_id),
        Err(error) => return db_error_response(error, &request_id),
    }
    let title = body
        .as_ref()
        .and_then(|Json(body)| body.get("title"))
        .and_then(Value::as_str)
        .map(|title| title.trim().chars().take(80).collect::<String>())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| "新会话".to_owned());
    match sessions
        .create(CreateSessionInput {
            user_id: user.sub,
            title: Some(title),
            git_branch: None,
            git_remote: None,
            workspace_id: Some(workspace_id),
        })
        .await
    {
        Ok(row) => (StatusCode::CREATED, Json(to_session(&row))).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

fn string_array(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|item| !item.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Debug, Deserialize)]
struct BrowseQuery {
    path: Option<String>,
}

async fn browse_workspace_directories(Query(query): Query<BrowseQuery>) -> Json<Value> {
    let requested = query
        .path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty());
    let path = requested.unwrap_or("/");
    let path = if std::path::Path::new(path).is_absolute() {
        std::path::PathBuf::from(path)
    } else {
        std::path::Path::new("/").join(path)
    };
    let mut result = serde_json::json!({
        "path": path.to_string_lossy(),
        "parent": path.parent().map(|parent| parent.to_string_lossy().into_owned()),
        "directories": [],
        "ok": false,
    });
    let Ok(mut entries) = tokio::fs::read_dir(&path).await else {
        result["error"] = serde_json::json!("cannot read directory");
        return Json(result);
    };
    let mut directories = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Ok(file_type) = entry.file_type().await else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "." || name == ".." {
            continue;
        }
        directories.push(serde_json::json!({
            "path": entry.path().to_string_lossy(),
            "name": name,
        }));
    }
    directories.sort_by(|left, right| {
        left["name"]
            .as_str()
            .unwrap_or("")
            .cmp(right["name"].as_str().unwrap_or(""))
    });
    result["directories"] = Value::Array(directories);
    result["ok"] = serde_json::json!(true);
    Json(result)
}

async fn create_workspace_directory(
    Extension(id): Extension<RequestId>,
    Json(body): Json<Value>,
) -> Response {
    let request_id = id.0;
    let parent_path = body
        .get("parentPath")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if parent_path.is_empty() || !std::path::Path::new(parent_path).is_absolute() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "parentPath must be an absolute directory",
            &request_id,
        );
    }
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return error_response(
            StatusCode::BAD_REQUEST,
            "name must be a single directory name",
            &request_id,
        );
    }
    if !tokio::fs::metadata(parent_path)
        .await
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
    {
        return error_response(
            StatusCode::BAD_REQUEST,
            "parentPath is not a directory",
            &request_id,
        );
    }
    let path = std::path::Path::new(parent_path).join(name);
    if tokio::fs::create_dir(&path).await.is_err() {
        return error_response(
            StatusCode::BAD_REQUEST,
            "cannot create directory",
            &request_id,
        );
    }
    let git = tokio::process::Command::new("git")
        .args(["init", "--quiet"])
        .current_dir(&path)
        .output()
        .await;
    if !git.map(|output| output.status.success()).unwrap_or(false) {
        let _ = tokio::fs::remove_dir_all(&path).await;
        return error_response(
            StatusCode::BAD_REQUEST,
            "failed to initialize Git repository",
            &request_id,
        );
    }
    (
        StatusCode::CREATED,
        Json(serde_json::json!({ "path": path.to_string_lossy() })),
    )
        .into_response()
}

async fn llm_hub_snapshot(
    State(state): State<AgentServiceState>,
    Extension(id): Extension<RequestId>,
) -> Response {
    let request_id = id.0;
    let Some(hub) = state.llm_hub.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "llm hub unavailable",
            &request_id,
        );
    };
    match hub.load().await {
        Ok(snapshot) => {
            let active = snapshot.settings.active_model_id.clone();
            let providers = snapshot
                .providers
                .iter()
                .map(|row| {
                    let has_key = row.api_key.as_deref().is_some_and(|key| !key.is_empty());
                    let mut value = serde_json::json!({
                        "id": row.id,
                        "name": row.name,
                        "presetId": row.preset_id,
                        "baseUrl": row.base_url,
                        "wireFormat": row.wire_format,
                        "authStrategy": row.auth_strategy,
                        "temperature": row.temperature,
                        "websiteUrl": row.website_url,
                        "category": row.category,
                        "hasApiKey": has_key,
                        "createdAt": format_prisma_datetime(&row.created_at),
                        "updatedAt": format_prisma_datetime(&row.updated_at),
                    });
                    if has_key {
                        if let Some(key) = &row.api_key {
                            let tail: String = key
                                .chars()
                                .rev()
                                .take(4)
                                .collect::<Vec<_>>()
                                .into_iter()
                                .rev()
                                .collect();
                            value["apiKeyMasked"] = serde_json::json!(format!("••••{tail}"));
                        }
                    }
                    value
                })
                .collect::<Vec<_>>();
            let models = snapshot
                .models
                .iter()
                .map(|row| {
                    serde_json::json!({
                        "id": row.id,
                        "providerId": row.provider_id,
                        "modelId": row.model_id,
                        "label": row.label,
                        "active": active.as_deref() == Some(row.id.as_str()),
                        "enabled": row.enabled,
                        "capabilities": row.capabilities.clone().unwrap_or_else(|| serde_json::json!({
                            "chat": true,
                            "vision": true,
                            "imageGeneration": true,
                        })),
                        "contextTokens": row.context_tokens,
                        "compressThresholdTokens": row.compress_threshold_tokens,
                        "maxOutputTokens": row.max_output_tokens,
                        "reasoningEnabled": row.reasoning_enabled,
                        "reasoningDialect": row.reasoning_dialect,
                        "supportedReasoningEfforts": row.supported_reasoning_efforts,
                        "defaultReasoningEffort": row.default_reasoning_effort,
                        "reasoningEffortMap": row.reasoning_effort_map,
                        "createdAt": format_prisma_datetime(&row.created_at),
                        "updatedAt": format_prisma_datetime(&row.updated_at),
                    })
                })
                .collect::<Vec<_>>();
            Json(serde_json::json!({
                "providers": providers,
                "models": models,
                "activeModelId": active,
            }))
            .into_response()
        }
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn list_remote_targets() -> Json<Value> {
    Json(serde_json::json!([]))
}

async fn list_plugins() -> Json<Value> {
    Json(serde_json::json!([]))
}

async fn refresh_plugins() -> Json<Value> {
    Json(serde_json::json!([]))
}

async fn accept_client_logs() -> StatusCode {
    StatusCode::NO_CONTENT
}

async fn context_limits(state: &AgentServiceState, row: &SessionRow) -> (u64, u64) {
    let mut limit_tokens = 128_000_u64;
    let mut threshold_tokens = None;
    if let Some(hub) = state.llm_hub.as_ref() {
        let active_model_id = match row.active_model_id.clone() {
            Some(id) => Some(id),
            None => hub
                .settings()
                .await
                .ok()
                .and_then(|settings| settings.active_model_id),
        };
        if let Some(model_id) = active_model_id {
            if let Ok(Some(model)) = hub.find_model(&model_id).await {
                if model.context_tokens > 0 {
                    limit_tokens = model.context_tokens as u64;
                }
                if model.compress_threshold_tokens > 0 {
                    threshold_tokens = Some(model.compress_threshold_tokens as u64);
                }
            }
        }
    }
    let threshold_tokens =
        threshold_tokens.unwrap_or_else(|| (limit_tokens as f64 * 0.8).floor() as u64);
    (limit_tokens, threshold_tokens)
}

fn estimate_message_tokens(messages: &[LlmMessage]) -> u64 {
    let mut tokens = 0_u64;
    for message in messages {
        match message {
            LlmMessage::User { content } => {
                tokens += estimate_tokens(&llm_user_text(content));
                if let LlmUserContent::Parts(parts) = content {
                    for part in parts {
                        if let LlmUserContentPart::ImageUrl { image_url } = part {
                            let length = image_url.url.encode_utf16().count() as u64;
                            tokens += length.min(24_000).div_ceil(4);
                        }
                    }
                }
            }
            LlmMessage::Tool { content, .. } => tokens += estimate_tokens(content),
            LlmMessage::Assistant {
                content,
                tool_calls,
            } => {
                tokens += estimate_tokens(content.as_deref().unwrap_or(""));
                if let Some(tool_calls) = tool_calls {
                    if !tool_calls.is_empty() {
                        if let Ok(encoded) = serde_json::to_string(tool_calls) {
                            tokens += estimate_tokens(&encoded);
                        }
                    }
                }
            }
        }
    }
    tokens.max(1)
}

fn llm_user_text(content: &LlmUserContent) -> String {
    match content {
        LlmUserContent::Text(text) => text.clone(),
        LlmUserContent::Parts(parts) => parts
            .iter()
            .filter_map(|part| match part {
                LlmUserContentPart::Text { text } => Some(text.as_str()),
                LlmUserContentPart::ImageUrl { .. } => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
    }
}

fn estimate_tokens(text: &str) -> u64 {
    if text.is_empty() {
        return 0;
    }
    let cjk = text.chars().filter(|ch| is_cjk(*ch)).count() as u64;
    let length = text.encode_utf16().count() as u64;
    cjk + length.saturating_sub(cjk).div_ceil(4)
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3000..=0x303f
            | 0x3040..=0x30ff
            | 0x3400..=0x4dbf
            | 0x4e00..=0x9fff
            | 0xf900..=0xfaff
            | 0xac00..=0xd7af
            | 0xff00..=0xffef
    )
}

#[derive(Debug, Deserialize, Default)]
struct CreateSessionBody {
    title: Option<String>,
    #[serde(rename = "workspaceId")]
    workspace_id: Option<String>,
    #[serde(rename = "gitBranch")]
    git_branch: Option<String>,
    #[serde(rename = "gitRemote")]
    git_remote: Option<String>,
}

async fn create_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    body: Option<Json<CreateSessionBody>>,
) -> Response {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    let title = body
        .title
        .map(|title| title.trim().chars().take(80).collect::<String>())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| "新会话".to_owned());
    let default_workspace = ensure_default_workspace(&state, &user.sub).await;
    let input = CreateSessionInput {
        user_id: user.sub,
        title: Some(title),
        git_branch: body.git_branch,
        git_remote: body.git_remote,
        workspace_id: body.workspace_id.or(default_workspace),
    };
    match sessions.create(input).await {
        Ok(row) => (StatusCode::CREATED, Json(to_session(&row))).into_response(),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn delete_session(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
    Path(session_id): Path<String>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    match sessions.delete(&user.sub, &session_id).await {
        Ok(true) => {
            if let Some(memory) = &state.memory {
                let _ = memory.purge(&session_id, &user.sub).await;
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => error_response(StatusCode::NOT_FOUND, "session not found", &request_id),
        Err(error) => db_error_response(error, &request_id),
    }
}

async fn clear_sessions(
    State(state): State<AgentServiceState>,
    Extension(user): Extension<AuthenticatedUser>,
    Extension(id): Extension<RequestId>,
) -> Response {
    let request_id = id.0;
    let Some(sessions) = state.sessions.as_ref() else {
        return error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "session store unavailable",
            &request_id,
        );
    };
    match sessions.clear_active(&user.sub).await {
        Ok(ids) => {
            if let Some(memory) = &state.memory {
                for id in &ids {
                    let _ = memory.purge(id, &user.sub).await;
                }
            }
            Json(json!({"deleted": ids})).into_response()
        }
        Err(error) => db_error_response(error, &request_id),
    }
}

fn db_error_response(error: DbError, request_id: &str) -> Response {
    tracing::error!(
        event = "agent_service.db_error",
        error = %error,
        request_id = request_id,
        "session database operation failed"
    );
    error_response(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal server error",
        request_id,
    )
}

fn to_session(row: &SessionRow) -> Session {
    Session {
        id: row.id.clone(),
        user_id: row.user_id.clone(),
        title: row.title.clone(),
        created_at: format_prisma_datetime(&row.created_at),
        updated_at: format_prisma_datetime(&row.updated_at),
        archived: row.archived.then_some(true),
        active_model_id: row.active_model_id.clone(),
        reasoning_effort: Some(
            row.reasoning_effort
                .as_deref()
                .and_then(LlmReasoningEffort::from_wire)
                .unwrap_or(LlmReasoningEffort::Off),
        ),
        git_branch: row.git_branch.clone(),
        git_remote: row.git_remote.clone(),
        bound_workflow_template_id: row.bound_workflow_template_id.clone(),
        remote_target_id: row.remote_target_id.clone(),
        workspace_id: row.workspace_id.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request as HttpRequest;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    use waw_contracts::tools::{ToolCatalogFixture, ToolCatalogRow};

    fn catalog() -> ToolCatalog {
        ToolCatalog::from_fixture(ToolCatalogFixture {
            schema: "waw-tool-catalog/1".to_owned(),
            count: 1,
            order: "name-asc-code-unit".to_owned(),
            tools: vec![ToolCatalogRow {
                name: "misc::echo".to_owned(),
                description: Some("Echo text".to_owned()),
                usage: Some("misc::echo".to_owned()),
                input_schema: serde_json::json!({"type": "object"}),
                source: None,
                scope: None,
                category: Some("misc".to_owned()),
            }],
        })
        .expect("catalog")
    }

    fn state() -> AgentServiceState {
        AgentServiceState {
            jwt: JwtCodec::new("test-secret"),
            catalog: Arc::new(catalog()),
            sessions: None,
            memory: None,
            llm_hub: None,
            workspace_settings: None,
            projects: None,
            agent: None,
        }
    }

    fn token(state: &AgentServiceState) -> String {
        state.jwt.sign(
            "user-1",
            "user@example.com",
            TokenType::Access,
            3600,
            Utc::now().timestamp(),
            "jti-1",
        )
    }

    async fn body_json(response: Response) -> Value {
        let bytes = response
            .into_body()
            .collect()
            .await
            .expect("body")
            .to_bytes();
        serde_json::from_slice(&bytes).expect("json")
    }

    #[test]
    fn context_estimator_matches_node() {
        assert_eq!(estimate_tokens(""), 0);
        assert_eq!(estimate_tokens("hello"), 2);
        assert_eq!(estimate_tokens("你好"), 2);
        assert_eq!(estimate_tokens("a你b"), 2);
        assert_eq!(estimate_message_tokens(&[]), 1);
        assert_eq!(
            estimate_message_tokens(&[LlmMessage::User {
                content: LlmUserContent::Text("你好".to_owned()),
            }]),
            2
        );
    }

    #[test]
    fn nullable_patch_distinguishes_absent_and_null() {
        assert_eq!(nullable_patch(None), None);
        assert_eq!(nullable_patch(Some(Value::Null)), Some(None));
        assert_eq!(
            nullable_patch(Some(Value::String("x".to_owned()))),
            Some(Some("x".to_owned()))
        );
    }

    #[tokio::test]
    async fn health_is_public_and_has_the_node_shape() {
        let response = router(state())
            .oneshot(
                HttpRequest::builder()
                    .uri("/health")
                    .header("x-request-id", "req-1")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::OK);
        let body = body_json(response).await;
        assert_eq!(body["status"], "ok");
        assert_eq!(body["requestId"], "req-1");
        assert_eq!(body["service"], "agent-service");
    }

    #[tokio::test]
    async fn tools_require_a_bearer_and_return_the_frozen_surface() {
        let app = router(state());
        let unauthorized = app
            .clone()
            .oneshot(
                HttpRequest::builder()
                    .uri("/tools")
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        let body = body_json(unauthorized).await;
        assert_eq!(body["statusCode"], 401);
        assert_eq!(body["message"], "missing bearer token");

        let authorized = app
            .oneshot(
                HttpRequest::builder()
                    .uri("/tools")
                    .header("authorization", format!("Bearer {}", token(&state())))
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(authorized.status(), StatusCode::OK);
        let body = body_json(authorized).await;
        assert_eq!(body.as_array().expect("array").len(), 1);
        assert_eq!(body[0]["name"], "misc::echo");
    }

    #[test]
    fn null_reasoning_effort_serializes_as_off() {
        let row = SessionRow {
            id: "s1".to_owned(),
            user_id: "u1".to_owned(),
            title: "t".to_owned(),
            archived: false,
            active_model_id: None,
            reasoning_effort: None,
            git_branch: None,
            git_remote: None,
            bound_workflow_template_id: None,
            remote_target_id: None,
            workspace_id: None,
            created_at: chrono::DateTime::from_timestamp(0, 0)
                .expect("time")
                .naive_utc(),
            updated_at: chrono::DateTime::from_timestamp(0, 0)
                .expect("time")
                .naive_utc(),
        };
        let session = to_session(&row);
        assert_eq!(session.reasoning_effort, Some(LlmReasoningEffort::Off));
        assert_eq!(session.archived, None);
    }

    #[tokio::test]
    async fn expired_tokens_return_the_jwt_error() {
        let state = state();
        let token = state.jwt.sign(
            "user-1",
            "user@example.com",
            TokenType::Access,
            1,
            Utc::now().timestamp() - 10,
            "jti-1",
        );
        let response = router(state.clone())
            .oneshot(
                HttpRequest::builder()
                    .uri("/tools")
                    .header("authorization", format!("Bearer {token}"))
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(body_json(response).await["message"], "token expired");
    }
}
