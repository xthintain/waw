// search_plugins：搜索已安装/npm 插件，并可主动加载进 40 发现槽位。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'

export const searchPluginsTool: ToolDefinition = {
  name: 'search_plugins',
  description:
    '搜索 skill/mcp/plugin（已安装 Hub + npm）。可用 loadId 加载已安装插件，或 loadRef 安装并加载 npm 包。槽位满 40 时挤出使用频率最低者（同频挤队列最后一个）。',
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: '关键词（名称/描述/包名）' },
      limit: { type: 'number', description: '返回条数，默认 12，最大 30' },
      loadId: { type: 'string', description: '可选：加载已安装插件 id 到发现槽位' },
      loadRef: { type: 'string', description: '可选：npm 包名，未安装则本地安装后加载' },
      version: { type: 'string', description: '配合 loadRef 的版本' },
    },
    required: ['q'],
  },
  source: 'builtin',
}

export function createSearchPluginsHandler(hub: PluginHubService): ToolHandler {
  return async (args): Promise<CallToolResult> => {
    const q = String(args.q ?? '').trim()
    if (!q) {
      return { content: [{ type: 'text', text: 'q is required' }], isError: true }
    }
    try {
      const result = await hub.discoverPlugins({
        q,
        limit: args.limit !== undefined ? Number(args.limit) : undefined,
        loadId: args.loadId ? String(args.loadId) : undefined,
        loadRef: args.loadRef ? String(args.loadRef) : undefined,
        version: args.version ? String(args.version) : undefined,
      })
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                query: result.query,
                hits: result.hits,
                loaded: result.loaded
                  ? {
                      id: result.loaded.id,
                      name: result.loaded.name,
                      loaded: result.loaded.loaded,
                      useCount: result.loaded.useCount,
                      toolCount: result.loaded.toolCount,
                      tools: result.loaded.tools.map((t) => t.name),
                      status: result.loaded.status,
                    }
                  : undefined,
                evicted: result.evicted,
                slotQueue: hub.getLoadedQueue(),
              },
              null,
              2,
            ),
          },
        ],
        isError: result.loaded?.status === 'error',
      }
    } catch (err) {
      return {
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      }
    }
  }
}

export function registerSearchPluginsTool(registry: ToolRegistry, hub: PluginHubService): void {
  registry.register(
    {
      ...searchPluginsTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createSearchPluginsHandler(hub),
  )
}
