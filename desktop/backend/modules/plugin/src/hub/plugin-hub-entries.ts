import type { PluginHubRuntimeState } from './plugin-hub.service'
import { log } from './plugin-hub-log'
import type { PluginHubService } from './plugin-hub.service'

import type {
  McpHubConfig,
  PluginHubConfig,
  PluginHubEntry,
  PluginHubStatus,
} from '@desktop/shared-types'

import type { McpServerConfig } from '../mcp/mcp-client'

import { connectMcpServer } from '../mcp/register-mcp'

import { BUILTIN_PLUGIN_ID } from '@desktop/shared/tools/builtin-ids'

import { HOOK_LINE_COUNT_GUARD_ID, HOOK_SYNTAX_GUARD_ID } from '@desktop/hooks/code-guard-hooks'

import { type StoredPluginHubEntry } from './plugin-hub-store'

import { ensureLocalInstallConfig } from './plugin-local-install'

import { readDiscoveredTools, withDiscoveredTools } from './plugin-runtime-lifecycle'

export function buildBuiltinEntry(svc: PluginHubService): PluginHubEntry {
  const tools = svc.registry.listByPluginId(BUILTIN_PLUGIN_ID)
  return {
    id: BUILTIN_PLUGIN_ID,
    kind: 'plugin',
    name: '内置工具',
    description:
      '系统预置（含 read_image / search_tools / load_tools / search_plugins / install/list/configure/reload/uninstall）；始终完整可用',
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

/** 内置 hook 插件（SyntaxGuard / LineCountGuard）：无工具、仅执行后钩子，只读展示。 */
export function buildHookEntries(_svc: PluginHubService): PluginHubEntry[] {
  const now = new Date().toISOString()
  const base = {
    config: { packageRef: '@waw/builtin-hooks' } as PluginHubConfig,
    status: 'connected' as const,
    statusMessage: '始终启用 · 仅问题注入模型上下文',
    toolCount: 0,
    tools: [],
    readonly: true,
    loaded: true,
    useCount: 0,
    installedAt: '1970-01-01T00:00:00.000Z',
    updatedAt: now,
  }
  return [
    {
      ...base,
      id: HOOK_SYNTAX_GUARD_ID,
      kind: 'hook',
      name: 'SyntaxGuard（语法自动检查）',
      description:
        '始终启用。编辑或创建代码文件后自动语法检查，并在聊天工具卡展示结果；仅发现语法错误时才把 callback 注入模型上下文。',
    },
    {
      ...base,
      id: HOOK_LINE_COUNT_GUARD_ID,
      kind: 'hook',
      name: 'LineCountGuard（行数守卫）',
      description:
        '始终启用。编辑或创建代码文件后统计行数，并在聊天工具卡展示；仅超过 1000 行时才把 callback 注入模型上下文。',
    },
  ]
}

export function toHubEntry(svc: PluginHubService, stored: StoredPluginHubEntry): PluginHubEntry {
  const loaded = svc.isLoaded(stored.id)
  const rt = svc.runtime.get(stored.id)
  const liveTools = svc.registry.listByPluginId(stored.id)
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
  let status: PluginHubStatus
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
    useCount: svc.getUseCount(stored.id),
    installedAt: stored.installedAt,
    updatedAt: stored.updatedAt,
  }
}

export function envOnlyEntry(
  svc: PluginHubService,
  id: string,
  name: string,
  rt: PluginHubRuntimeState,
): PluginHubEntry {
  const tools = svc.registry.listByPluginId(id)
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

export async function connectStoredMcp(
  svc: PluginHubService,
  stored: StoredPluginHubEntry,
): Promise<void> {
  let working = stored
  const cfg0 = stored.config as McpHubConfig
  if (cfg0.installSource === 'npm' && cfg0.packageRef) {
    try {
      const ensured = await ensureLocalInstallConfig(stored.id, cfg0)
      if (
        ensured.command !== cfg0.command ||
        ensured.installPath !== cfg0.installPath ||
        ensured.resolvedVersion !== cfg0.resolvedVersion ||
        JSON.stringify(ensured.args) !== JSON.stringify(cfg0.args)
      ) {
        working = {
          ...stored,
          config: ensured,
          updatedAt: new Date().toISOString(),
        }
        svc.store.upsert(working)
      } else {
        working = { ...stored, config: ensured }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      svc.runtime.set(stored.id, { status: 'error', statusMessage: msg })
      log.error({ pluginId: stored.id, err: msg }, 'plugin hub local install/restore failed')
      return
    }
  }

  const cfg = working.config as McpHubConfig
  const mcpCfg: McpServerConfig = {
    name: working.name,
    command: cfg.command,
    args: cfg.args,
    env: cfg.env,
  }
  try {
    svc.registry.unregisterByPluginId(working.id)
    const conn = await connectMcpServer(svc.registry, mcpCfg, working.id, log)
    const tools = svc.registry.listByPluginId(working.id)
    const nextConfig = withDiscoveredTools(cfg, tools)
    svc.store.upsert({
      ...working,
      config: nextConfig,
      updatedAt: new Date().toISOString(),
    })
    svc.runtime.set(working.id, {
      status: 'connected',
      connection: conn,
      lastUsedAt: Date.now(),
      inFlight: 0,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    svc.runtime.set(working.id, { status: 'error', statusMessage: msg })
    log.error({ pluginId: working.id, err: msg }, 'plugin hub mcp connect failed')
  }
}

export async function connectEnvMcp(
  svc: PluginHubService,
  id: string,
  cfg: McpServerConfig,
): Promise<void> {
  svc.envConfigs.set(id, cfg)
  try {
    const conn = await connectMcpServer(svc.registry, cfg, id, log)
    const tools = svc.registry.listByPluginId(id).map((t) => ({
      name: t.name,
      description: t.description,
    }))
    svc.envToolIndex.set(id, tools)
    svc.runtime.set(id, {
      status: 'connected',
      connection: conn,
      lastUsedAt: Date.now(),
      inFlight: 0,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    svc.runtime.set(id, { status: 'error', statusMessage: msg })
  }
}

export async function disconnectMcp(svc: PluginHubService, id: string): Promise<void> {
  const rt = svc.runtime.get(id)
  if (rt?.connection) {
    await rt.connection.close().catch(() => undefined)
  }
  svc.registry.unregisterByPluginId(id)
  svc.runtime.delete(id)
}
