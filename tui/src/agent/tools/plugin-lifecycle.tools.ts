// 插件生命周期内置工具：plugin::list / plugin::configure / plugin::reload / plugin::uninstall
// （import 见 plugin-import.tool.ts；install 面 TUI v1 只有 installLocalDir/importFromConfig）。
// 复制自 agent-service@8cce5c34 business/tools/plugin-lifecycle.tools.ts（fork）。
// 剪除面：
//   1) 无逻辑剪除；import 路径 TUI 化（plugin-hub.js / registry.js / builtin-ids.js / logging/index.js）。
//   2) 依赖的 hub.update / hub.remove / hub.reloadOne / hub.reloadAll 由 Task 10 补到
//      PluginHubService（Task 7 审查登记：web 原版消费这些方法，TUI 补齐后本文件可原样 fork）。
//   3) 文案微调：load_tools/search_tools → TUI 工具名 tool::load/tool::search；configure 的
//      version 语义注明 TUI 仅记录元数据（无 npm 重装）；uninstall 注明仅删 installDir 内目录。
// 保留：四工具定义与 handler 结构、summarize/textResult、builtin 包裹与 source:'builtin' 原逻辑。
import type {
  CallToolResult,
  McpHubConfig,
  PluginHubEntry,
  ToolDefinition,
} from '@waw/shared-types'
import type { PluginHubService } from '../plugin-hub/plugin-hub.js'
import type { ToolHandler, ToolRegistry } from './registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from './builtin-ids.js'
import { layerLogger } from '../../logging/index.js'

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
    '列出插件 Hub：含 loaded（进程已激活）/useCount。扩展工具对模型完整可调用需 tool::load；请用 tool::search 搜工具名。',
  inputSchema: { type: 'object', properties: {} },
  usage: '列出插件 Hub：含 loaded/useCount。扩展工具对模型完整可调用需 tool::load。',
  source: 'builtin',
}

export const configurePluginTool: ToolDefinition = {
  name: 'plugin::configure',
  description:
    '更新已安装插件配置：可改 name、description、env（合并写入）。TUI v1 的 version 仅记录元数据，不触发本地重装。不可改内置/env 只读项。',
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: '插件 id（plugin::list 返回）' },
      name: { type: 'string' },
      description: { type: 'string' },
      version: { type: 'string', description: '版本号；TUI v1 仅记录元数据（无 npm 重装）' },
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
  description:
    '重新加载插件：传入 id 则重载单个（未拉起会拉起）；不传 id 则重载全部（仅重连已拉起的进程）。',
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
  description: '删除插件：断开 MCP、移除 Hub 元数据，并删除安装目录（仅限插件安装根内，防误删）。',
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
