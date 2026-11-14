// ToolBootstrap：启动时把内置工具 + 工作流工具 + 插件 Hub MCP 注册到 ToolRegistry。
import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common'
import type { AgentConfig } from '../config/config'
import { PluginHubService } from './plugin-hub/plugin-hub.service'
import { WorkspaceSettingsService } from './settings/workspace-settings.service'
import { SshRemoteService } from './remote/ssh-remote.service'
import { RemoteAgentHub } from './remote/remote-agent-hub'
import { registerRemoteAgentDaemonTool } from './tools/host/remote-agent-daemon.tool'
import { rootLogger } from '../shared/logger'
import { registerAgentTools, registerBuiltinTools, ToolRegistry } from './tools'
import { registerGoalTools } from './tools/builtin/goal.tools'
import { registerPlanTools } from './tools/builtin/plan.tools'
import { registerSearchConversationContextTools } from './tools/builtin/search-conversation-context.tool'
import { registerWorkflowTools } from './tools/workflow/workflow.tools'
import { registerSubagentTool } from './tools/builtin/subagent.tool'
import { registerSchedulerTool } from './tools/builtin/scheduler.tool'
import { emitSubagentWake } from './subagent-wake-bus'
import type { ConversationMemory } from './conversation-memory'
import { PrismaService } from '../db/prisma.service'
import type { SubagentRunnerPort, WorkflowRunnerPort, WorkflowTemplatePort } from './tools/ports'
import type { SessionStore } from './session-store'
import { WorkspaceProjectsStore } from './workspaces/workspace-projects.store'
import { LlmHubService } from './llm-hub/llm-hub.service'
import { SchedulerService } from './scheduler/scheduler.service'
import { SessionToolDisableStore } from './tools/surface/session-tool-disables'
import { BdyCoreService } from './bdy/bdy-core.service'

const log = rootLogger.child({ module: 'tools-bootstrap' })

@Injectable()
export class ToolBootstrap implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(ToolRegistry) private readonly registry: ToolRegistry,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
    @Inject(PluginHubService) private readonly pluginHub: PluginHubService,
    @Inject(WorkspaceSettingsService) private readonly workspaceSettings: WorkspaceSettingsService,
    @Inject(SshRemoteService) private readonly remote: SshRemoteService,
    @Inject(RemoteAgentHub) private readonly remoteAgents: RemoteAgentHub,
    @Inject('WorkflowRunnerPort') private readonly workflowRunner: WorkflowRunnerPort,
    @Inject('AgentRunnerPort') private readonly agentRunner: SubagentRunnerPort,
    @Inject('WorkflowTemplatePort') private readonly workflowTemplates: WorkflowTemplatePort,
    @Inject('SessionStore') private readonly sessions: SessionStore,
    @Inject('ConversationMemory') private readonly memory: ConversationMemory,
    @Inject(WorkspaceProjectsStore) private readonly workspaces: WorkspaceProjectsStore,
    @Inject(LlmHubService) private readonly llmHub: LlmHubService,
    @Inject(SchedulerService) private readonly scheduler: SchedulerService,
    @Inject(SessionToolDisableStore) private readonly toolDisables: SessionToolDisableStore,
    @Inject(BdyCoreService) private readonly bdyCore: BdyCoreService,
    @Optional() @Inject(PrismaService) private readonly prisma?: PrismaService,
  ) {}

  async onModuleInit(): Promise<void> {
    registerBuiltinTools(this.registry, this.workspaceSettings, this.remote, {
      projects: this.workspaces,
      sessions: this.sessions,
      llmHub: this.llmHub,
      disableStore: this.toolDisables,
      bdy: this.bdyCore,
    })
    // OCR 凭证/模型写入 LLM Hub（category=ocr），与聊天模型同仓
    await this.llmHub.ensureOcrBoundFromEnv()
    registerGoalTools(this.registry, this.memory)
    registerPlanTools(this.registry, this.memory, this.workspaceSettings)
    registerSearchConversationContextTools(this.registry, {
      sessions: this.sessions,
      memory: this.memory,
      prisma: this.prisma,
    })
    registerAgentTools(this.registry, this.pluginHub)
    registerRemoteAgentDaemonTool(this.registry, this.remoteAgents)
    registerWorkflowTools(this.registry, {
      runner: this.workflowRunner,
      templates: this.workflowTemplates,
      sessions: this.sessions,
    })
    registerSubagentTool(this.registry, {
      runner: this.agentRunner,
      tools: this.registry,
      pluginHub: this.pluginHub,
      settings: this.workspaceSettings,
      llmHub: this.llmHub,
      // 后台 subagent 完成 → 事件总线广播 → gateway 自动唤醒主对话续跑
      onWake: (payload) => emitSubagentWake(payload),
    })
    registerSchedulerTool(this.registry, { scheduler: this.scheduler })
    log.info({ count: this.registry.list().length }, 'builtin + workflow tools registered')
    await this.pluginHub.bootstrap(this.cfg.mcpServers)
    log.info({ count: this.registry.list().length }, 'plugin hub bootstrap complete')
  }

  async onModuleDestroy(): Promise<void> {
    await this.pluginHub.onModuleDestroy()
  }
}
