// search_tools：搜索已拥有的扩展工具（简要信息）；不含内置工具。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { isBuiltinToolDef } from './run-tool-surface'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('search-tools', 'tool', 'basic')

export const searchToolsTool: ToolDefinition = {
  name: 'tool::search',
  description:
    '搜索已连接/已注册的扩展工具（MCP 等），返回名称与简要用法。不含内置工具。需要调用时先 load_tools 加载详情。',
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: '关键词（工具名/描述/插件名）' },
      limit: { type: 'number', description: '返回条数，默认 20，最大 50' },
    },
    required: ['q'],
  },
  usage:
    '搜索已连接/已注册的扩展工具（MCP 等），返回名称与简要用法。需要调用时先 search_tools 再 load_tools。',
  source: 'builtin',
}

export function createSearchToolsHandler(registry: ToolRegistry): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const q = String(args.q ?? '').trim()
    log.info({ requestId, event: 'search_tools.start', q: q || undefined }, 'tool::search start')
    const t0 = Date.now()
    if (!q) {
      log.warn(
        { requestId, event: 'search_tools.failed', ms: Date.now() - t0, reason: 'empty q' },
        'tool::search empty q',
      )
      return { content: [{ type: 'text', text: 'q is required' }], isError: true }
    }
    const limit = args.limit !== undefined ? Number(args.limit) : 20
    const surface = ctx.toolSurface
    const hits = surface
      ? surface.searchBriefs(q, limit)
      : registry
          .list()
          .filter((d) => !isBuiltinToolDef(d))
          .filter((d) => {
            const hay = [d.name, d.description, d.pluginName, d.pluginId]
              .filter(Boolean)
              .join(' ')
              .toLowerCase()
            return hay.includes(q.toLowerCase())
          })
          .slice(0, Math.min(Math.max(1, Math.floor(limit) || 20), 50))
          .map((d) => ({
            name: d.name,
            brief: (d.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 48) || '（无说明）',
            pluginId: d.pluginId,
            pluginName: d.pluginName,
          }))

    log.info(
      { requestId, event: 'search_tools.done', ms: Date.now() - t0, q, count: hits.length },
      'tool::search done',
    )
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ query: q, count: hits.length, hits }, null, 2),
        },
      ],
    }
  }
}

export function registerSearchToolsTool(registry: ToolRegistry): void {
  registry.register(
    {
      ...searchToolsTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSearchToolsHandler(registry),
  )
}
