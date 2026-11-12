// Agent 目录 HTTP：当前仅内置 default（后续可扩多 agent CRUD）。
import { Controller, Get, Inject } from '@nestjs/common'
import type { Agent } from '@desktop/shared-types'
import type { AgentConfig } from '../config/config'
import { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('agents-controller', 'sys', 'basic')

@Controller('agents')
export class AgentsController {
  constructor(
    @Inject('AgentConfig') private readonly cfg: AgentConfig,
    @Inject(LlmHubService) private readonly llmHub: LlmHubService,
    @Inject(ToolRegistry) private readonly registry: ToolRegistry,
  ) {}

  @Get()
  async list(): Promise<Agent[]> {
    const active = await this.llmHub.getActiveProfile()
    const model = active?.model
      ? active.model
      : this.cfg.llmApiKey
        ? this.cfg.llmDefaultModel
        : `stub(${this.cfg.llmDefaultModel})`
    const agents: Agent[] = [
      {
        id: 'default',
        userId: 'system',
        name: active?.name ?? 'Default Agent',
        model,
        tools: this.registry.list().map((t) => t.name),
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]
    log.debug({ count: agents.length, model }, 'agents list')
    return agents
  }
}
