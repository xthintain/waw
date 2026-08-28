// load_tools：把扩展工具详细用法加载进本轮上下文（advertise 完整 schema）；不含内置工具。
import type { CallToolResult, ToolDefinition } from '@waw/shared-types'
import type { PluginHubService } from '../plugin-hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids'
import { isBuiltinToolDef } from './run-tool-surface'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('load-tools', 'tool', 'basic')

export const loadToolsTool: ToolDefinition = {
  name: 'tool::load',
  description:
    '将扩展工具的详细用法加载到本轮上下文，并加入可调用的 tools 列表。不含内置工具（内置已始终可用）。可传 names 数组。',
  inputSchema: {
    type: 'object',
    properties: {
      names: {
        type: 'array',
        items: { type: 'string' },
        description: '要加载的工具名列表',
      },
      name: { type: 'string', description: '单个工具名（与 names 二选一或合并）' },
    },
  },
  usage: '将扩展工具的详细用法加载到本轮上下文，并加入可调用的 tools 列表。',
  source: 'builtin',
}

function collectNames(args: Record<string, unknown>): string[] {
  const out: string[] = []
  if (typeof args.name === 'string' && args.name.trim()) out.push(args.name.trim())
  if (Array.isArray(args.names)) {
    for (const n of args.names) {
      if (typeof n === 'string' && n.trim()) out.push(n.trim())
    }
  }
  return [...new Set(out)]
}

export function createLoadToolsHandler(
  registry: ToolRegistry,
  hub?: PluginHubService,
): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const names = collectNames(args)
    log.info({ requestId, event: 'load_tools.start', names }, 'tool::load start')
    const t0 = Date.now()
    if (names.length === 0) {
      log.warn(
        { requestId, event: 'load_tools.failed', ms: Date.now() - t0, reason: 'no names' },
        'tool::load no names',
      )
      return {
        content: [{ type: 'text', text: 'name or names is required' }],
        isError: true,
      }
    }
    if (!ctx.toolSurface) {
      log.warn(
        { requestId, event: 'load_tools.failed', ms: Date.now() - t0, reason: 'no tool surface' },
        'tool::load no tool surface',
      )
      return {
        content: [
          {
            type: 'text',
            text: 'load_tools requires an active run tool surface（本轮广告面不可用）',
          },
        ],
        isError: true,
      }
    }

    const loaded: unknown[] = []
    const skipped: Array<{ name: string; reason: string }> = []

    for (const name of names) {
      const tool = registry.get(name)
      if (!tool) {
        skipped.push({ name, reason: 'tool not found in registry（插件可能未连接）' })
        continue
      }
      if (isBuiltinToolDef(tool.definition)) {
        skipped.push({
          name,
          reason: 'builtin tools are always available; not loadable via load_tools',
        })
        continue
      }

      const pluginId = tool.definition.pluginId
      if (pluginId && hub && !hub.isLoaded(pluginId) && !pluginId.startsWith('env:')) {
        try {
          await hub.loadPlugin(pluginId)
        } catch (err) {
          skipped.push({
            name,
            reason: `failed to activate plugin: ${err instanceof Error ? err.message : String(err)}`,
          })
          continue
        }
      }

      // 激活后工具名可能已在 registry；再取一次
      if (!registry.get(name)) {
        skipped.push({ name, reason: 'tool missing after plugin activate' })
        continue
      }

      ctx.toolSurface.advertise([name])
      const detail = ctx.toolSurface.detailFor(name)
      if (detail) loaded.push(detail)
    }

    log.info(
      {
        requestId,
        event: 'load_tools.done',
        ms: Date.now() - t0,
        loaded: loaded.length,
        skipped: skipped.length,
      },
      'tool::load done',
    )
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              loaded,
              skipped,
              advertisedNow: loaded.map((x) => (x as { name: string }).name),
              hint: '已加载工具将出现在后续轮次的 tools 列表中，可直接 function-call。',
            },
            null,
            2,
          ),
        },
      ],
      isError: loaded.length === 0 && skipped.length > 0,
    }
  }
}

export function registerLoadToolsTool(registry: ToolRegistry, hub?: PluginHubService): void {
  registry.register(
    {
      ...loadToolsTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: BUILTIN_PLUGIN_NAME,
      source: 'builtin',
    },
    createLoadToolsHandler(registry, hub),
  )
}
