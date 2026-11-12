// search_plugins：搜索已安装/npm 插件包，并可激活（连接进程）；不等于对模型广告完整 schema。
import type { CallToolResult, ToolDefinition } from '@desktop/shared-types'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('search-plugins', 'tool', 'basic')

export const searchPluginsTool: ToolDefinition = {
  name: 'plugin::search',
  description:
    '搜索 skill/mcp/plugin（已安装 Hub + npm，或 GitHub 全仓库 / ClawHub skill 市场）。可用 loadId 激活已安装插件进程，或 loadRef 安装并激活 npm 包。扩展工具要对本轮模型可调用，请再用 load_tools。',
  inputSchema: {
    type: 'object',
    properties: {
      q: { type: 'string', description: '关键词（名称/描述/包名）' },
      limit: { type: 'number', description: '返回条数，默认 12，最大 30' },
      source: {
        type: 'string',
        enum: ['auto', 'npm', 'github', 'clawhub'],
        description:
          'github = 搜 GitHub 仓库，命中后可用 plugin::install 传 owner/repo；clawhub = 搜 ClawHub skill，命中后传 clawhub:owner/slug 安装；默认 auto = 已安装 + npm',
      },
      loadId: { type: 'string', description: '可选：激活已安装插件 id（连接进程）' },
      loadRef: { type: 'string', description: '可选：npm 包名，未安装则本地安装后激活' },
      version: { type: 'string', description: '配合 loadRef 的版本' },
    },
    required: ['q'],
  },
  usage:
    '搜索 skill/mcp/plugin（已安装 Hub + npm，source=github / clawhub 时搜对应市场）。可用 loadId 激活、loadRef 安装并激活。',
  source: 'builtin',
}

export function createSearchPluginsHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const q = String(args.q ?? '').trim()
    log.info(
      {
        requestId,
        event: 'plugin.search.start',
        q: q || undefined,
        loadId: args.loadId ?? undefined,
        loadRef: args.loadRef ?? undefined,
      },
      'plugin::search start',
    )
    const t0 = Date.now()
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
        source: parseSource(args.source),
      })
      log.info(
        {
          requestId,
          event: 'plugin.search.done',
          ms: Date.now() - t0,
          q,
          hits: result.hits?.length ?? 0,
        },
        'plugin::search done',
      )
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
                rateLimited: result.rateLimited,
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
      log.error(
        {
          requestId,
          event: 'plugin.search.failed',
          ms: Date.now() - t0,
          q,
          err: err instanceof Error ? err.message : String(err),
        },
        'plugin::search failed',
      )
      return {
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
        isError: true,
      }
    }
  }
}

function parseSource(raw: unknown): 'auto' | 'npm' | 'github' | 'clawhub' | undefined {
  return raw === 'github' || raw === 'npm' || raw === 'auto' || raw === 'clawhub' ? raw : undefined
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
