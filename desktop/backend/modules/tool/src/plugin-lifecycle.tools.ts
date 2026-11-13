// 插件生命周期内置工具：list / configure / reload / uninstall（install 见 install-plugin.tool）。
import type {
  CallToolResult,
  McpHubConfig,
  PluginHubEntry,
  ToolDefinition,
} from '@desktop/shared-types'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from '@desktop/shared/tools/tool-registry'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '@desktop/shared/tools/builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('plugin-lifecycle', 'tool', 'basic')

function summarize(entry: PluginHubEntry): Record<string, unknown> {
  const cfg = entry.config as McpHubConfig
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    status: entry.status,
    statusMessage: entry.statusMessage,
    loaded: entry.loaded ?? false,
    useCount: entry.useCount ?? 0,
    toolCount: entry.toolCount,
    tools: entry.tools.map((t) => t.name),
    packageRef: cfg.packageRef,
    version: cfg.version,
    resolvedVersion: cfg.resolvedVersion,
    installPath: cfg.installPath,
    readonly: entry.readonly,
  }
}

function textResult(data: unknown, isError = false): CallToolResult {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
    isError,
  }
}

export const listPluginsTool: ToolDefinition = {
  name: 'plugin::list',
  description:
    '列出插件 Hub：含 loaded（进程已激活）/useCount。扩展工具对模型完整可调用需 load_tools；请用 search_tools 搜工具名。',
  inputSchema: { type: 'object', properties: {} },
  usage: '列出插件 Hub：含 loaded/useCount。扩展工具对模型完整可调用需 load_tools。',
  source: 'builtin',
}

export const configurePluginTool: ToolDefinition = {
  name: 'plugin::configure',
  description:
    '更新已安装插件配置：可改 name、description、env、version（version 变更会触发本地重装）。不可改内置/env 只读项。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '插件 id（list_plugins 返回）' },
      name: { type: 'string' },
      description: { type: 'string' },
      version: { type: 'string', description: 'npm 版本；变更则重装到 data/plugins/<id>' },
      env: {
        type: 'object',
        description: '合并写入 MCP env（字符串键值）',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['id'],
  },
  usage: '更新已安装插件配置：可改 name/description/env/version。',
  source: 'builtin',
}

export const reloadPluginTool: ToolDefinition = {
  name: 'plugin::reload',
  description: '重新加载插件：传入 id 则重载单个（npm 包会 ensure 本地安装）；不传 id 则重载全部。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '可选；省略则 reload all' },
    },
  },
  usage: '重新加载插件：传 id 重载单个，不传重载全部。',
  source: 'builtin',
}

export const uninstallPluginTool: ToolDefinition = {
  name: 'plugin::uninstall',
  description: '删除插件：断开 MCP、移除 Hub 元数据，并删除项目本地 data/plugins/<id> 安装目录。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '插件 id' },
    },
    required: ['id'],
  },
  usage: '删除插件：断开 MCP、移除 Hub 元数据并删除本地安装目录。',
  source: 'builtin',
}

export function createListPluginsHandler(hub: PluginHubService): ToolHandler {
  return async (_args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    log.info({ requestId, event: 'plugin.list.start' }, 'plugin::list start')
    const t0 = Date.now()
    const r = textResult(hub.list().map(summarize))
    log.info({ requestId, event: 'plugin.list.done', ms: Date.now() - t0 }, 'plugin::list done')
    return r
  }
}

export function createConfigurePluginHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const id = String(args.id ?? '').trim()
    log.info(
      { requestId, event: 'plugin.configure.start', id: id || undefined },
      'plugin::configure start',
    )
    const t0 = Date.now()
    if (!id) return textResult('id is required', true)
    const existing = hub.get(id)
    if (!existing) {
      log.warn(
        {
          requestId,
          event: 'plugin.configure.failed',
          ms: Date.now() - t0,
          id,
          reason: 'not found',
        },
        'plugin::configure not found',
      )
      return textResult(`plugin not found: ${id}`, true)
    }
    if (existing.readonly) return textResult('plugin is readonly', true)

    const name = args.name !== undefined ? String(args.name) : undefined
    const description = args.description !== undefined ? String(args.description) : undefined
    const version = args.version !== undefined ? String(args.version) : undefined
    const envRaw = args.env
    let env: Record<string, string> | undefined
    if (envRaw && typeof envRaw === 'object' && !Array.isArray(envRaw)) {
      env = {}
      for (const [k, v] of Object.entries(envRaw as Record<string, unknown>)) {
        env[k] = String(v)
      }
    }

    const prevCfg = existing.config as McpHubConfig
    const nextCfg: McpHubConfig | undefined =
      existing.kind === 'mcp' && (version !== undefined || env)
        ? {
            ...prevCfg,
            ...(version !== undefined ? { version } : {}),
            ...(env ? { env: { ...(prevCfg.env ?? {}), ...env } } : {}),
          }
        : undefined

    try {
      const entry = await hub.update(id, {
        name,
        description,
        config: nextCfg,
      })
      log.info(
        {
          requestId,
          event: 'plugin.configure.done',
          ms: Date.now() - t0,
          id,
          status: entry.status,
        },
        'plugin::configure done',
      )
      return textResult(summarize(entry), entry.status === 'error')
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'plugin.configure.failed',
          ms: Date.now() - t0,
          id,
          err: err instanceof Error ? err.message : String(err),
        },
        'plugin::configure failed',
      )
      return textResult(err instanceof Error ? err.message : String(err), true)
    }
  }
}

export function createReloadPluginHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const id = args.id !== undefined ? String(args.id).trim() : ''
    log.info(
      { requestId, event: 'plugin.reload.start', id: id || undefined },
      'plugin::reload start',
    )
    const t0 = Date.now()
    try {
      let r: CallToolResult
      if (id) {
        const entry = await hub.reloadOne(id)
        r = textResult(summarize(entry), entry.status === 'error')
      } else {
        const list = await hub.reloadAll()
        r = textResult(list.map(summarize))
      }
      log.info(
        { requestId, event: 'plugin.reload.done', ms: Date.now() - t0, id: id || undefined },
        'plugin::reload done',
      )
      return r
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'plugin.reload.failed',
          ms: Date.now() - t0,
          id: id || undefined,
          err: err instanceof Error ? err.message : String(err),
        },
        'plugin::reload failed',
      )
      return textResult(err instanceof Error ? err.message : String(err), true)
    }
  }
}

export function createUninstallPluginHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const id = String(args.id ?? '').trim()
    log.info(
      { requestId, event: 'plugin.uninstall.start', id: id || undefined },
      'plugin::uninstall start',
    )
    const t0 = Date.now()
    if (!id) return textResult('id is required', true)
    try {
      await hub.remove(id)
      log.info(
        { requestId, event: 'plugin.uninstall.done', ms: Date.now() - t0, id },
        'plugin::uninstall done',
      )
      return textResult({ ok: true, removed: id })
    } catch (err) {
      log.error(
        {
          requestId,
          event: 'plugin.uninstall.failed',
          ms: Date.now() - t0,
          id,
          err: err instanceof Error ? err.message : String(err),
        },
        'plugin::uninstall failed',
      )
      return textResult(err instanceof Error ? err.message : String(err), true)
    }
  }
}

export function registerPluginLifecycleTools(registry: ToolRegistry, hub: PluginHubService): void {
  const wrap = (def: ToolDefinition, handler: ToolHandler) =>
    registry.register(
      {
        ...def,
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
        source: def.source ?? 'builtin',
      },
      handler,
    )
  wrap(listPluginsTool, createListPluginsHandler(hub))
  wrap(configurePluginTool, createConfigurePluginHandler(hub))
  wrap(reloadPluginTool, createReloadPluginHandler(hub))
  wrap(uninstallPluginTool, createUninstallPluginHandler(hub))
}
