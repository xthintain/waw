// PluginHubEntry 读模型映射（纯读，无写操作）：builtin / stored / env 三类条目。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-hub.service.ts（fork 剪裁版）。
// 从 plugin-hub.ts 拆分的原因：三者是纯读映射（只调 registry/runtime/store 读、isLoaded/getUseCount），
// 与生命周期状态机弱耦合；抽出后 plugin-hub.ts 跨过 800 行评估线（硬规则）。
// 注意：本模块 只 import type 自 './plugin-hub.js'（PluginHubRuntimeState），无运行时循环。
import type { PluginHubEntry } from '@waw/shared-types'
import type { ToolRegistry } from '../tools/registry.js'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '../tools/builtin-ids.js'
import type { StoredPluginHubEntry } from './plugin-hub-store.js'
import type { PluginHubRuntimeState } from './plugin-hub.js'
import { readDiscoveredTools } from './plugin-runtime-lifecycle.js'

/** 内置条目：registry 里 BUILTIN_PLUGIN_ID 下工具全量（描述随工具面演进） */
export function buildBuiltinEntry(registry: ToolRegistry): PluginHubEntry {
  const tools = registry.listByPluginId(BUILTIN_PLUGIN_ID)
  return {
    id: BUILTIN_PLUGIN_ID,
    kind: 'plugin',
    name: BUILTIN_PLUGIN_NAME,
    description:
      '系统预置工具（shell/fs/echo/ask_human/apply_patch/tool::*/shell::*/plugin::*）；始终完整可用',
    config: { packageRef: '@waw/builtin-tools' },
    status: 'connected',
    toolCount: tools.length,
    tools,
    readonly: true,
    loaded: true,
    useCount: 0,
    installedAt: '1970-01-01T00:00:00.000Z',
    updatedAt: new Date().toISOString(),
  }
}

/** stored → PluginHubEntry 映射（含 status/tools/useCount 运行态默认值）。 */
export function toHubEntry(
  stored: StoredPluginHubEntry,
  deps: {
    registry: ToolRegistry
    runtime: ReadonlyMap<string, PluginHubRuntimeState>
    isLoaded(id: string): boolean
    getUseCount(id: string): number
  },
): PluginHubEntry {
  const loaded = deps.isLoaded(stored.id)
  const rt = deps.runtime.get(stored.id)
  const liveTools = deps.registry.listByPluginId(stored.id)
  const cached = readDiscoveredTools(stored.config)
  const tools =
    liveTools.length > 0
      ? liveTools
      : cached.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: { type: 'object' as const, properties: {} },
          source: 'mcp' as const,
          pluginId: stored.id,
          pluginName: stored.name,
        }))
  let status: PluginHubEntry['status']
  if (loaded) {
    status = rt?.status ?? (stored.kind === 'mcp' ? 'error' : 'installed')
  } else {
    status = rt?.status === 'error' ? 'error' : 'installed'
  }
  return {
    id: stored.id,
    kind: stored.kind,
    name: stored.name,
    description: stored.description,
    config: stored.config,
    status,
    statusMessage: loaded
      ? (rt?.statusMessage ?? (stored.kind === 'mcp' && !rt?.connection ? '进程未连接' : undefined))
      : (rt?.statusMessage ?? '未启用进程；search/load 后才会拉起'),
    toolCount: tools.length,
    tools,
    readonly: false,
    loaded,
    useCount: deps.getUseCount(stored.id),
    installedAt: stored.installedAt,
    updatedAt: stored.updatedAt,
  }
}

/** env MCP 条目（只读；配置不落盘） */
export function envOnlyEntry(
  id: string,
  name: string,
  rt: PluginHubRuntimeState,
  registry: ToolRegistry,
): PluginHubEntry {
  const tools = registry.listByPluginId(id)
  return {
    id,
    kind: 'mcp',
    name,
    description: '来自 MCP_SERVERS 环境变量（只读；启动时只检查，load 后才拉起）',
    config: { command: '(env)', args: [] },
    status: rt.status,
    statusMessage: rt.statusMessage,
    toolCount: tools.length,
    tools,
    readonly: true,
    loaded: true,
    useCount: 0,
    installedAt: '1970-01-01T00:00:00.000Z',
    updatedAt: new Date().toISOString(),
  }
}
