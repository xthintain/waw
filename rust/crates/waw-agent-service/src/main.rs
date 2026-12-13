//! `waw-agent-service` binary: connect PostgreSQL, load the frozen catalogue,
//! and serve the Phase 3 HTTP surface on `PORT` (default 3001).

use std::process::ExitCode;
use std::sync::Arc;

use tracing_subscriber::EnvFilter;

use waw_agent_service::api::router;
use waw_agent_service::catalog::ToolCatalog;
use waw_agent_service::config::AgentServiceConfig;
use waw_agent_service::{AgentRuntime, AgentServiceState, HubLlm};
use waw_auth::JwtCodec;
use waw_db::repos::llm_hub::LlmHubRepository;
use waw_db::repos::sessions::SessionRepository;
use waw_db::repos::workspace::{WorkspaceProjectRepository, WorkspaceSettingsRepository};
use waw_db::{Db, SessionMemoryService};
use waw_llm::ProviderRegistry;
use waw_runtime::{ConversationMemory, WawToolsExecutor};
use waw_tools_host::WawToolsHost;

#[tokio::main]
async fn main() -> ExitCode {
    init_tracing();
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            tracing::error!(event = "agent_service.startup.failed", error = %error);
            ExitCode::FAILURE
        }
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = AgentServiceConfig::from_env()?;
    let catalog = ToolCatalog::load_surface(&config.tool_catalog_path)?;
    tracing::info!(
        event = "agent_service.catalog.loaded",
        count = catalog.len(),
        path = %config.tool_catalog_path.display(),
        "tool catalogue loaded"
    );

    let db = Db::connect(&config.database_url).await?;
    db.assert_waw_schema().await?;
    let sessions = SessionRepository::new(db.clone());
    let memory = ConversationMemory::from_service(SessionMemoryService::new(db.clone()));
    let llm_hub = LlmHubRepository::new(db.clone());
    let workspace_settings = WorkspaceSettingsRepository::new(db.clone());
    let projects = WorkspaceProjectRepository::new(db.clone());
    let catalog = Arc::new(catalog);

    let tools_host = WawToolsHost::discover();
    match tools_host.hello(std::time::Duration::from_secs(5)).await {
        Ok(snapshot) => tracing::info!(
            event = "agent_service.tools.ready",
            count = snapshot.tool_count(),
            version = %snapshot.version
        ),
        Err(error) => tracing::warn!(
            event = "agent_service.tools.unavailable",
            error = %error,
            "native tool sidecar unavailable; tool calls will fail"
        ),
    }
    let llm_registry = Arc::new(ProviderRegistry::with_reqwest()?);
    let workspace_root = std::env::current_dir()?;
    let definitions = catalog.definitions().to_vec();
    let tools = Arc::new(waw_agent_service::host_tools::HostTools::new(
        Arc::new(WawToolsExecutor::new(
            tools_host,
            definitions.clone(),
            workspace_root,
        )),
        sessions.clone(),
        sessions.memory(),
        workspace_settings.clone(),
        llm_hub.clone(),
        definitions.clone(),
    ));
    let agent = AgentRuntime::new(
        HubLlm::new(llm_hub.clone(), llm_registry),
        tools,
        memory.clone(),
        sessions.clone(),
        llm_hub.clone(),
        workspace_settings.clone(),
        projects.clone(),
    )
    .with_definitions(definitions);
    let state = AgentServiceState {
        jwt: JwtCodec::new(&config.jwt_secret),
        catalog,
        sessions: Some(sessions),
        memory: Some(memory),
        llm_hub: Some(llm_hub),
        workspace_settings: Some(workspace_settings),
        projects: Some(projects),
        agent: Some(Arc::new(agent)),
    };

    let listener = tokio::net::TcpListener::bind((config.bind.as_str(), config.port)).await?;
    tracing::info!(
        event = "agent_service.start",
        port = config.port,
        "agent-service HTTP listening"
    );
    axum::serve(listener, router(state)).await?;
    Ok(())
}

fn init_tracing() {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let _ = tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .with_current_span(false)
        .with_span_list(false)
        .try_init();
}
