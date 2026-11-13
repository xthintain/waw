// llm::list_models：列出 LLM Hub 全部模型条目 id，供 cmd::subagent.task.modelId 指派。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import type { LlmHubService } from '@desktop/llm-hub/llm-hub.service'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('list-models', 'tool', 'basic')

export const listModelsTool: ToolDefinition = {
  name: 'llm::list_models',
  category: 'llm',
  description:
    '列出当前 LLM Hub 已配置的全部模型。返回每条的 Hub id（给 cmd::subagent 的 task.modelId 用）、上游 modelId、供应商名、是否为当前 active。不含 API Key。',
  inputSchema: { type: 'object', properties: {} },
  usage:
    '派发 cmd::subagent 前先调用，用返回的 `id` 填 `task.modelId`（Hub UUID）。也可用上游 `modelId` 名，但 id 最稳。',
  source: 'builtin',
}

export function createListModelsHandler(llmHub: LlmHubService): ToolHandler {
  return async (_args, ctx): Promise<CallToolResult> => {
    log.info({ requestId: ctx.requestId, event: 'list_models.start' }, 'llm::list_models start')
    const snap = await llmHub.snapshot()
    const providers = new Map(snap.providers.map((p) => [p.id, p.name]))
    const models = snap.models.map((m) => ({
      id: m.id,
      modelId: m.modelId,
      label: m.label ?? null,
      providerId: m.providerId,
      providerName: providers.get(m.providerId) ?? null,
      active: m.active,
    }))
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            { activeModelId: snap.activeModelId, count: models.length, models },
            null,
            2,
          ),
        },
      ],
    }
  }
}

export function registerListModelsTool(registry: ToolRegistry, llmHub: LlmHubService): void {
  registry.register(
    {
      ...listModelsTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createListModelsHandler(llmHub),
  )
}
