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
import { BdyCoreService } from '@desktop/bdy/bdy-core.service'
import { AgentRunner } from '@desktop/agent/agent-runner'
import { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { WorkspaceSettingsService } from '@desktop/settings/workspace-settings.service'
import { SshRemoteService } from '@desktop/remote/ssh-remote.service'
import { WorkspaceProjectsStore } from '@desktop/workspace/workspace-projects.store'
import { RemoteAgentHub } from '@desktop/remote/remote-agent-hub'
import { RemoteAgentTokenService } from '@desktop/remote/remote-agent-token.service'
import { RemoteAgentGateway } from './api/remote-agent.gateway'
import { ToolBootstrap } from './tools-bootstrap'
import { SchedulerService } from '@desktop/scheduler/scheduler.service'
import { PerformanceProbeService } from '@desktop/shared/performance-probe.service'
import { ImageB64CacheJanitor } from '@desktop/shared/image-b64-cache-janitor'
import { ToolExecutor } from '@desktop/tool/tool-executor'
import { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { SessionToolDisableStore } from '@desktop/session/tools/session-tool-disables'
import { InMemoryConversationMemory } from '@desktop/session/conversation-memory'
import { InMemorySessionStore } from '@desktop/session/session-store'
import { PrismaConversationMemory } from '@desktop/session/prisma-conversation-memory'
import { PrismaSessionStore } from '@desktop/session/prisma-session-store'
import { SessionRunService } from '@desktop/session/session-run.service'
import { GitInfoService } from '@desktop/git/git-info.service'
import { WorkflowRunnerService } from '@desktop/workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from '@desktop/workflow/templates/workflow-template.service'
import { PrismaService } from './db/prisma.service'
import { JwtAuthGuard } from '@desktop/shared/jwt-auth.guard'
import { createMemoryRedis } from '@desktop/shared/redis'
import { rootLogger } from '@desktop/shared/logger'
import { LoggingInterceptor } from '@desktop/shared/logging.interceptor'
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
    {
      provide: WorkflowTemplateService,
      useFactory: (prisma?: PrismaService) => new WorkflowTemplateService(prisma),
      inject: useDb ? [PrismaService] : [],
    },
    {
      provide: WorkflowRunnerService,
      useFactory: (
        agentRunner: AgentRunner,
        tools: ToolRegistry,
        toolExecutor: ToolExecutor,
        memory: import('@desktop/session/conversation-memory').ConversationMemory,
        sessions: import('@desktop/session/session-store').SessionStore,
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
