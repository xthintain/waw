// 无 HTTP/WS 的轻量 Nest 上下文：per-run worker 自举 Agent/LLM/工具/DB。
import { Module } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { INestApplicationContext } from '@nestjs/common'
import { AgentRunner } from '../../agents/agent-runner'
import { buildAgentSystemPrompt } from '../../business/prompts/build-agent-system-prompt'
import { PluginHubService } from '../../business/plugin-hub/plugin-hub.service'
import { LlmHubService } from '../../business/llm-hub/llm-hub.service'
import { WorkspaceSettingsService } from '../../business/settings/workspace-settings.service'
import { ToolExecutor } from '../../business/tools/surface/tool-executor'
import { ToolRegistry, registerBuiltinTools, registerAgentTools } from '../../business/tools'
import { InMemoryConversationMemory } from '../../business/conversation-memory'
import { InMemorySessionStore } from '../../business/session-store'
import { PrismaConversationMemory } from '../../business/session/prisma-conversation-memory'
import { PrismaSessionStore } from '../../business/session/prisma-session-store'
import { GitInfoService } from '../../business/git/git-info.service'
import { PrismaService } from '../../db/prisma.service'
import { createMemoryRedis } from '../../shared/redis'
import { rootLogger } from '../../shared/logger'
import { loadConfig, type AgentConfig } from '../../config/config'

const useDb = Boolean(process.env.DATABASE_URL) && !process.env.LLM_HUB_STORE_PATH

@Module({
  providers: [
    { provide: 'AgentConfig', useFactory: (): AgentConfig => loadConfig() },
    ...(useDb ? [PrismaService] : []),
    {
      provide: WorkspaceSettingsService,
      useFactory: (prisma?: PrismaService) => new WorkspaceSettingsService(prisma),
      inject: useDb ? [PrismaService] : [],
    },
    GitInfoService,
    {
      provide: LlmHubService,
      useFactory: (cfg: AgentConfig, prisma?: PrismaService) => new LlmHubService(cfg, prisma),
      inject: useDb ? ['AgentConfig', PrismaService] : ['AgentConfig'],
    },
    { provide: 'LlmProvider', useExisting: LlmHubService },
    ToolRegistry,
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
  ],
})
export class WorkflowWorkerModule {}

export interface WorkflowWorkerRuntime {
  app: INestApplicationContext
  agentRunner: AgentRunner
  tools: ToolRegistry
  toolExecutor: ToolExecutor
  memory: import('../../business/conversation-memory').ConversationMemory
  getToolUseCount?: (pluginId: string) => number
  buildSystemPrompt: (opts: {
    registry: ToolRegistry
    toolSurface: import('../../business/tools/surface/run-tool-surface').RunToolSurface
    extraSystem?: string
  }) => Promise<string>
}

/** 启动 worker 运行时并注册内置/插件工具（不含 workflow_run，避免 worker 内再套 Run） */
export async function bootstrapWorkflowWorkerRuntime(): Promise<WorkflowWorkerRuntime> {
  const app = await NestFactory.createApplicationContext(WorkflowWorkerModule, {
    logger: ['error', 'warn'],
  })
  const cfg = app.get<AgentConfig>('AgentConfig')
  const tools = app.get(ToolRegistry)
  const settings = app.get(WorkspaceSettingsService)
  const pluginHub = app.get(PluginHubService)
  registerBuiltinTools(tools, settings)
  registerAgentTools(tools, pluginHub)
  // 默认跳过 MCP/插件冷启动（避免拖慢每次 Run、并防止 stdio MCP 子进程拖住 systemd --wait）
  // 需要插件时设 WAW_WORKFLOW_WORKER_PLUGINS=1
  if (process.env.WAW_WORKFLOW_WORKER_PLUGINS === '1') {
    await pluginHub.bootstrap(cfg.mcpServers)
  }

  return {
    app,
    agentRunner: app.get(AgentRunner),
    tools,
    toolExecutor: app.get(ToolExecutor),
    memory: app.get('ConversationMemory'),
    getToolUseCount: (pluginId: string) => pluginHub.getUseCount(pluginId),
    buildSystemPrompt: (o) => buildAgentSystemPrompt(o),
  }
}
