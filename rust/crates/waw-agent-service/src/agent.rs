//! Concrete `waw-agent` ports for the agent-service process.
//!
//! The run loop itself lives in `waw-agent`; this module binds it to the real
//! database, the conversation-memory facade, the LLM Hub, and the native tool
//! sidecar. Keeping the adapters here means the core stays transport- and
//! storage-free, and every integration point can be replaced in tests.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use waw_agent::{
    action_queue::ActionQueue, BoxFuture, Cancellation, Clock, ExecutionRoots, Llm, RunPorts,
    RunRegistry, SessionStore, ToolExecutor, Workspace, WorkspaceError,
};
use waw_db::repos::sessions::SessionRepository;
use waw_db::repos::workspace::{WorkspaceProjectRepository, WorkspaceSettingsRepository};
use waw_db::SessionMemoryService;
use waw_runtime::{ConversationMemory, DbSessionStore};

use crate::llm::HubLlm;

/// Everything one WebSocket run needs, shared by the HTTP state.
#[derive(Clone)]
pub struct AgentRuntime {
    pub llm: Arc<dyn Llm>,
    pub tools: Arc<dyn ToolExecutor>,
    pub sessions: Arc<dyn SessionStore>,
    pub workspace: Arc<dyn Workspace>,
    pub clock: Arc<dyn Clock>,
    pub registry: Arc<RunRegistry>,
    pub memory: ConversationMemory,
    pub session_repo: SessionRepository,
    pub llm_hub: waw_db::repos::llm_hub::LlmHubRepository,
    pub projects: WorkspaceProjectRepository,
    pub definitions: Arc<Vec<waw_contracts::tools::ToolDefinition>>,
    pub settings: WorkspaceSettingsRepository,
    /// Per-run user action queues keyed `user:session`.
    pub queues: Arc<Mutex<HashMap<String, Arc<ActionQueue>>>>,
    /// `resume` HITL waits keyed by call id (Node `AgentGateway.pendingHtl`).
    pub resume_hitl: Arc<Mutex<HashMap<String, crate::resume::PendingResumeHitl>>>,
}

impl AgentRuntime {
    pub fn new(
        llm: HubLlm,
        tools: Arc<dyn ToolExecutor>,
        memory: ConversationMemory,
        session_repo: SessionRepository,
        llm_hub: waw_db::repos::llm_hub::LlmHubRepository,
        workspace_settings: WorkspaceSettingsRepository,
        projects: WorkspaceProjectRepository,
    ) -> Self {
        Self {
            llm: Arc::new(llm),
            tools,
            sessions: Arc::new(DbSessionStore::with_memory(memory.clone())),
            clock: Arc::new(SystemClock),
            registry: Arc::new(RunRegistry::default()),
            memory,
            llm_hub,
            projects: projects.clone(),
            workspace: Arc::new(DbWorkspace::new(
                session_repo.clone(),
                workspace_settings.clone(),
                projects.clone(),
            )),
            settings: workspace_settings,
            session_repo,
            definitions: Arc::new(Vec::new()),
            queues: Arc::new(Mutex::new(HashMap::new())),
            resume_hitl: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Attach the frozen tool surface used to render the system prompt.
    pub fn with_definitions(
        mut self,
        definitions: Vec<waw_contracts::tools::ToolDefinition>,
    ) -> Self {
        self.definitions = Arc::new(definitions);
        self
    }

    pub fn ports(&self) -> RunPorts {
        RunPorts {
            llm: Arc::clone(&self.llm),
            tools: Arc::clone(&self.tools),
            sessions: Arc::clone(&self.sessions),
            workspace: Arc::clone(&self.workspace),
            clock: Arc::clone(&self.clock),
        }
    }

    /// Memory service used by the REST context endpoint (same L1 as runs).
    pub fn memory_service(&self) -> ConversationMemory {
        self.memory.clone()
    }
}

/// Resolve a session's project roots, falling back to the global workspace.
#[derive(Clone)]
pub struct DbWorkspace {
    sessions: SessionRepository,
    settings: WorkspaceSettingsRepository,
    projects: WorkspaceProjectRepository,
}

impl DbWorkspace {
    pub fn new(
        sessions: SessionRepository,
        settings: WorkspaceSettingsRepository,
        projects: WorkspaceProjectRepository,
    ) -> Self {
        Self {
            sessions,
            settings,
            projects,
        }
    }
}

impl Workspace for DbWorkspace {
    fn resolve(
        &self,
        user_id: String,
        session_id: String,
    ) -> BoxFuture<'static, Result<ExecutionRoots, WorkspaceError>> {
        let workspace = self.clone();
        Box::pin(async move {
            let session = workspace
                .sessions
                .get(&user_id, &session_id)
                .await
                .map_err(|error| WorkspaceError::new(error.to_string()))?;
            if let Some(workspace_id) = session.and_then(|session| session.workspace_id) {
                if let Some(project) = workspace
                    .projects
                    .get(&user_id, &workspace_id)
                    .await
                    .map_err(|error| WorkspaceError::new(error.to_string()))?
                {
                    return Ok(ExecutionRoots {
                        primary_root: Some(project.primary_root),
                        writable_roots: extra_roots(&project.extra_roots),
                        remote_target_id: project.remote_target_id,
                        remote_workspace_root: None,
                    });
                }
            }
            let settings = workspace
                .settings
                .get_global()
                .await
                .map_err(|error| WorkspaceError::new(error.to_string()))?;
            Ok(ExecutionRoots {
                primary_root: settings.map(|settings| settings.workspace_root),
                writable_roots: Vec::new(),
                remote_target_id: None,
                remote_workspace_root: None,
            })
        })
    }
}

pub(crate) fn extra_roots(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// Tokio-backed clock for the core's coalescer and retry delays.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl SystemClock {
    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0)
    }
}

impl Clock for SystemClock {
    fn now_ms(&self) -> u64 {
        Self::now_ms()
    }

    fn sleep(&self, delay_ms: u64, cancel: Cancellation) -> BoxFuture<'static, ()> {
        Box::pin(async move {
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(delay_ms);
            loop {
                if cancel.is_cancelled() {
                    return;
                }
                let now = tokio::time::Instant::now();
                if now >= deadline {
                    return;
                }
                tokio::time::sleep((deadline - now).min(std::time::Duration::from_millis(25)))
                    .await;
            }
        })
    }
}

/// Build the production runtime pieces that only need the memory facade.
pub fn memory_store(service: SessionMemoryService) -> ConversationMemory {
    ConversationMemory::from_service(service)
}
