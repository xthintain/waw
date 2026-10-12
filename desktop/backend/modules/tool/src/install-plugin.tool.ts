// install_plugin：LLM 可调用，触发插件 Hub npm 安装并注册 MCP 工具。
import type { CallToolResult, ToolDefinition, PluginHubEntry } from '@desktop/shared-types'
import type { PluginHubService } from '@desktop/plugin/hub/plugin-hub.service'
import type { ToolHandler, ToolRegistry } from './tool-registry'
import { BUILTIN_PLUGIN_ID } from './builtin-ids'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('install-plugin', 'tool', 'basic')

export const installPluginTool: ToolDefinition = {
  name: 'plugin::install',
  description:
    '从 npm 安装 MCP 插件到项目本地（data/plugins/<id>）并写入 Hub 元数据；安装成功后工具自动注册。参数 ref 为 npm 包名（如 browser-use-mcp、@scope/pkg）。可用 list_plugins / configure_plugin / reload_plugin / uninstall_plugin 管理。',
  inputSchema: {
    type: 'object',
    properties: {
      ref: { type: 'string', description: 'npm 包名' },
      name: { type: 'string', description: 'Hub 中显示名称（可选，默认从包名推导）' },
      version: { type: 'string', description: '版本号（可选）' },
      pluginDescription: { type: 'string', description: 'Hub 中显示的插件说明（可选）' },
    },
    required: ['ref'],
  },
  usage:
    '从 npm 安装 MCP 插件到项目本地（data/plugins/<id>）并写入 Hub 元数据；安装成功后工具自动注册。',
  source: 'builtin',
}

export function createInstallPluginHandler(hub: PluginHubService): ToolHandler {
  return async (args, ctx): Promise<CallToolResult> => {
    const requestId = ctx.requestId
    const ref = String(args.ref ?? '').trim()
    log.info(
      { requestId, event: 'plugin.install.start', ref: ref || undefined },
      'plugin::install start',
    )
    const t0 = Date.now()
    if (!ref) {
      return { content: [{ type: 'text', text: 'ref is required' }], isError: true }
    }
    try {
      const entry = await hub.agentInstall({
        ref,
        name: args.name ? String(args.name) : undefined,
        version: args.version ? String(args.version) : undefined,
        description: args.pluginDescription ? String(args.pluginDescription) : undefined,
        requestedBy: 'agent',
      })
      log.info(
        { requestId, event: 'plugin.install.done', ms: Date.now() - t0, ref, status: entry.status },
        'plugin::install done',
      )
      return {
        content: [{ type: 'text', text: JSON.stringify(summarizeInstall(entry), null, 2) }],
        isError: entry.status === 'error',
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.error(
        { requestId, event: 'plugin.install.failed', ms: Date.now() - t0, ref, err: msg },
        'plugin::install failed',
      )
      return { content: [{ type: 'text', text: msg }], isError: true }
    }
  }
}

function summarizeInstall(entry: PluginHubEntry): Record<string, unknown> {
  const cfg = entry.config as {
    packageRef?: string
    installPath?: string
    resolvedVersion?: string
  }
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    status: entry.status,
    statusMessage: entry.statusMessage,
    toolCount: entry.toolCount,
    tools: entry.tools.map((t) => t.name),
    packageRef: cfg.packageRef,
    installPath: cfg.installPath,
    resolvedVersion: cfg.resolvedVersion,
  }
}

/** 注册 install_plugin 到 registry（需 PluginHubService）。 */
export function registerInstallPluginTool(registry: ToolRegistry, hub: PluginHubService): void {
  registry.register(
    {
      ...installPluginTool,
      pluginId: BUILTIN_PLUGIN_ID,
      pluginName: '内置工具',
    },
    createInstallPluginHandler(hub),
  )
}
