// agent-service 模块装配：Prisma 持久化 + AgentRunner + WS gateway。
import { Module } from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core'
import { AgentGateway } from './api/agent.gateway'
import { AgentsController } from './api/agents.controller'
import { HealthController } from './api/health.controller'
import { PluginHubController } from './api/plugin-hub.controller'
import { LlmHubController } from './api/llm-hub.controller'
import { SettingsController } from './api/settings.controller'
import { RemoteTargetsController } from './api/remote-targets.controller'
import { RemoteAgentsController } from './api/remote-agents.controller'
import { WorkspacesController } from './api/workspaces.controller'
import { SessionsController } from './api/sessions.controller'
import { ToolsController } from './api/tools.controller'
import { WorkflowsController } from './api/workflows.controller'
import { BdyController } from './api/bdy.controller'
import { PresentController } from './api/present.controller'
import { BdyCoreService } from './business/bdy/bdy-core.service'
import { BdyRestoreService } from './business/bdy/bdy-restore.service'
import { AgentRunner } from './agents/agent-runner'
import { PluginHubService } from './business/plugin-hub/plugin-hub.service'
import { LlmHubService } from './business/llm-hub/llm-hub.service'
import { WorkspaceSettingsService } from './business/settings/workspace-settings.service'
import { SshRemoteService } from './business/remote/ssh-remote.service'
import { WorkspaceProjectsStore } from './business/workspaces/workspace-projects.store'
import { WorkspaceFsService } from './business/workspaces/workspace-fs.service'
import { RemoteAgentHub } from './business/remote/remote-agent-hub'
import { RemoteAgentTokenService } from './business/remote/remote-agent-token.service'
import { RemoteAgentGateway } from './api/remote-agent.gateway'
import { ToolBootstrap } from './business/tools-bootstrap'
import { SchedulerService } from './business/scheduler/scheduler.service'
import { PerformanceProbeService } from './shared/performance-probe.service'
import { ImageB64CacheJanitor } from './business/ocr/image-b64-cache-janitor'
import { ToolExecutor } from './business/tools/surface/tool-executor'
import { ToolRegistry } from './business/tools/surface/tool-registry'
import { SessionToolDisableStore } from './business/tools/surface/session-tool-disables'
import { InMemoryConversationMemory } from './business/conversation-memory'
import { InMemorySessionStore } from './business/session-store'
import { PrismaConversationMemory } from './business/session/prisma-conversation-memory'
import { PrismaSessionStore } from './business/session/prisma-session-store'
import { SessionRunService } from './business/session/session-run.service'
import { GitInfoService } from './business/git/git-info.service'
import { WorkflowRunnerService } from './workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from './workflow/templates/workflow-template.service'
import { PrismaService } from './db/prisma.service'
import { JwtAuthGuard } from './shared/jwt-auth.guard'
import { createMemoryRedis } from './shared/redis'
import { rootLogger } from './shared/logger'
import { LoggingInterceptor } from './shared/logging.interceptor'
import { loadConfig, type AgentConfig } from './config/config'

const useDb = Boolean(process.env.DATABASE_URL) && !process.env.LLM_HUB_STORE_PATH

@Module({
  controllers: [
    HealthController,
    AgentsController,
    SessionsController,
    ToolsController,
    PluginHubController,
    LlmHubController,
    SettingsController,
    RemoteTargetsController,
    RemoteAgentsController,
    WorkspacesController,
    WorkflowsController,
    BdyController,
    PresentController,
  ],
  providers: [
    { provide: 'AgentConfig', useFactory: (): AgentConfig => loadConfig() },
    ...(useDb ? [PrismaService] : []),
    {
      provide: WorkspaceSettingsService,
      useFactory: (prisma?: PrismaService) => new WorkspaceSettingsService(prisma),
      inject: useDb ? [PrismaService] : [],
    },
    {
      provide: WorkspaceProjectsStore,
      useFactory: (prisma?: PrismaService) => new WorkspaceProjectsStore(prisma),
      inject: useDb ? [PrismaService] : [],
    },
    RemoteAgentHub,
    RemoteAgentTokenService,
    BdyCoreService,
    BdyRestoreService,
    WorkspaceFsService,
    SshRemoteService,
    RemoteAgentGateway,
    GitInfoService,
    SessionRunService,
    SchedulerService,
    {
      provide: LlmHubService,
      useFactory: (cfg: AgentConfig, prisma?: PrismaService) => new LlmHubService(cfg, prisma),
      inject: useDb ? ['AgentConfig', PrismaService] : ['AgentConfig'],
    },
    { provide: 'LlmProvider', useExisting: LlmHubService },
    ToolRegistry,
    SessionToolDisableStore,
    {
      provide: PluginHubService,
      useFactory: (registry: ToolRegistry, prisma?: PrismaService) =>
        new PluginHubService(registry, prisma),
      inject: useDb ? [ToolRegistry, PrismaService] : [ToolRegistry],
    },
    {
      provide: ToolExecutor,
      useFactory: (registry: ToolRegistry, hub: PluginHubService) =>
        new ToolExecutor(registry, rootLogger.child({ module: 'tool-executor' }), hub),
      inject: [ToolRegistry, PluginHubService],
    },
    AgentRunner,
    { provide: 'AgentRunnerPort', useExisting: AgentRunner },
    {
      provide: WorkflowTemplateService,
      useFactory: (prisma?: PrismaService) => new WorkflowTemplateService(prisma),
      inject: useDb ? [PrismaService] : [],
    },
    { provide: 'WorkflowTemplatePort', useExisting: WorkflowTemplateService },
    {
      provide: WorkflowRunnerService,
      useFactory: (
        agentRunner: AgentRunner,
        tools: ToolRegistry,
        toolExecutor: ToolExecutor,
        memory: import('./business/conversation-memory').ConversationMemory,
        sessions: import('./business/session-store').SessionStore,
        pluginHub: PluginHubService,
        prisma?: PrismaService,
      ) =>
        new WorkflowRunnerService(
          agentRunner,
          tools,
          toolExecutor,
          memory,
          sessions,
          pluginHub,
          prisma,
        ),
      inject: useDb
        ? [
            AgentRunner,
            ToolRegistry,
            ToolExecutor,
            'ConversationMemory',
            'SessionStore',
            PluginHubService,
            PrismaService,
          ]
        : [
            AgentRunner,
            ToolRegistry,
            ToolExecutor,
            'ConversationMemory',
            'SessionStore',
            PluginHubService,
          ],
    },
    { provide: 'WorkflowRunnerPort', useExisting: WorkflowRunnerService },
    ToolBootstrap,
    PerformanceProbeService,
    ImageB64CacheJanitor,
    {
      provide: 'SessionStore',
      useFactory: (prisma?: PrismaService, git?: GitInfoService) =>
        useDb && prisma ? new PrismaSessionStore(prisma, git) : new InMemorySessionStore(),
      inject: useDb ? [PrismaService, GitInfoService] : [],
    },
    {
      provide: 'ConversationMemory',
      useFactory: (cfg: AgentConfig, prisma?: PrismaService) => {
        if (useDb && prisma) {
          return new PrismaConversationMemory(
            prisma,
            createMemoryRedis(cfg),
            undefined,
            undefined,
            undefined,
          )
        }
        return new InMemoryConversationMemory()
      },
      inject: useDb ? ['AgentConfig', PrismaService] : ['AgentConfig'],
    },
    AgentGateway,
    JwtAuthGuard,
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_INTERCEPTOR, useClass: LoggingInterceptor },
  ],
})
export class AppModule {}
