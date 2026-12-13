//! Prisma-compatible repositories.
//!
//! One module per Node business domain rather than one module per table, so a
//! caller can mirror an existing service:
//!
//! - [`auth_user`] — `"User"` in the runtime-resolved auth schema;
//! - [`llm_hub`] — providers, models, hub settings;
//! - [`workspace`] — workspace settings and projects;
//! - [`sessions`] — sessions, session memory, session runs;
//! - [`workflow`] — workflow runs and templates;
//! - [`remote_targets`] — SSH / local / agentWs targets;
//! - [`plugin_hub`] — hub entries and slot settings;
//! - [`e2b_history`] — e2b sandbox connection history.
//!
//! Every write supplies `updatedAt` explicitly; the Prisma columns are
//! `NOT NULL` with no database default.

pub mod auth_user;
pub mod e2b_history;
pub mod llm_hub;
pub mod plugin_hub;
pub mod remote_targets;
pub mod sessions;
pub mod workflow;
pub mod workspace;

pub use auth_user::{AuthUserRepository, CreateUserInput, UserRecord};
pub use e2b_history::{E2bHistoryRepository, E2bSandboxRow, RecordE2bSandbox};
pub use llm_hub::{
    LlmHubRepository, LlmHubSettingsRow, LlmHubSnapshot, LlmModelRecord, LlmModelRow,
    LlmProviderRecord, LlmProviderRow,
};
pub use plugin_hub::{
    PluginHubEntryRecord, PluginHubEntryRow, PluginHubRepository, PluginSlotSettingsRow,
};
pub use remote_targets::{
    CreateRemoteTarget, RemoteTargetRecord, RemoteTargetRow, RemoteTargetsRepository,
};
pub use sessions::{
    CreateSessionInput, SessionMemoryRepository, SessionMemoryRow, SessionMemoryUpsert,
    SessionMetaPatch, SessionOutcome, SessionRepository, SessionRow, SessionRunRepository,
    SessionRunRow, StartSessionRun,
};
pub use workflow::{
    CreateWorkflowRun, CreateWorkflowTemplate, UpdateWorkflowTemplate, WorkflowRepository,
    WorkflowRunPatch, WorkflowRunRow, WorkflowTemplateRow,
};
pub use workspace::{
    CreateWorkspaceProject, WorkspaceProjectPatch, WorkspaceProjectRepository, WorkspaceProjectRow,
    WorkspaceSettingsRepository, WorkspaceSettingsRow,
};
