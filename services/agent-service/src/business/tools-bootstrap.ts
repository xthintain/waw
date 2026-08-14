// ToolBootstrap：启动时把内置工具 + 工作流工具 + 插件 Hub MCP 注册到 ToolRegistry。
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import type { AgentConfig } from '../config/config'
import { PluginHubService } from './plugin-hub/plugin-hub.service'
import { WorkspaceSettingsService } from './settings/workspace-settings.service'
import { rootLogger } from '../shared/logger'
import { registerAgentTools, registerBuiltinTools, ToolRegistry } from './tools'
import { registerWorkflowTools } from './tools/workflow.tools'
import { WorkflowRunnerService } from '../workflow/runner/workflow-runner.service'
import { WorkflowTemplateService } from '../workflow/templates/workflow-template.service'
import type { SessionStore } from './session-store'

const log = rootLogger.child({ module: 'tools-bootstrap' })

@Injectable()
export class ToolBootstrap implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(ToolRegistry) private readonly registry: ToolRegistry,
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
    @Inject(PluginHubService) private readonly pluginHub: PluginHubService,
    @Inject(WorkspaceSettingsService) private readonly workspaceSettings: WorkspaceSettingsService,
    @Inject(WorkflowRunnerService) private readonly workflowRunner: WorkflowRunnerService,
    @Inject(WorkflowTemplateService) private readonly workflowTemplates: WorkflowTemplateService,
    @Inject('SessionStore') private readonly sessions: SessionStore,
  ) {}

  async onModuleInit(): Promise<void> {
    registerBuiltinTools(this.registry, this.workspaceSettings)
    registerAgentTools(this.registry, this.pluginHub)
    registerWorkflowTools(this.registry, {
      runner: this.workflowRunner,
      templates: this.workflowTemplates,
      sessions: this.sessions,
    })
    log.info({ count: this.registry.list().length }, 'builtin + workflow tools registered')
    await this.pluginHub.bootstrap(this.cfg.mcpServers)
    log.info({ count: this.registry.list().length }, 'plugin hub bootstrap complete')
  }

  async onModuleDestroy(): Promise<void> {
    await this.pluginHub.onModuleDestroy()
  }
}
