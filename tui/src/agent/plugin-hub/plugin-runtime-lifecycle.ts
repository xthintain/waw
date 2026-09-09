// 外部 MCP 进程生命周期：启动只检查、load 才拉起、闲置回收。不另建 Hub。
// 复制自 agent-service@8cce5c34 business/plugin-hub/plugin-runtime-lifecycle.ts（fork）。
// 剪除面：无（原文件即纯函数、无 Nest/DB/日志 import；TUI 原样保留全部导出）。
import { existsSync, statSync } from 'node:fs'
import type { McpHubConfig, SkillHubConfig, ToolDefinition } from '@waw/shared-types'
import type { StoredPluginHubEntry } from './plugin-hub-store.js'

export const DEFAULT_PLUGIN_IDLE_TTL_MS = 15 * 60 * 1000
export const DEFAULT_PLUGIN_IDLE_CHECK_MS = 30 * 1000

export interface PluginInspectResult {
  ok: boolean
  message: string
}

export interface DiscoveredToolBrief {
  name: string
  description?: string
}

export function pluginIdleTtlMs(): number {
  const n = Number(process.env.PLUGIN_IDLE_TTL_MS ?? DEFAULT_PLUGIN_IDLE_TTL_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PLUGIN_IDLE_TTL_MS
}

export function pluginIdleCheckMs(): number {
  const n = Number(process.env.PLUGIN_IDLE_CHECK_MS ?? DEFAULT_PLUGIN_IDLE_CHECK_MS)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PLUGIN_IDLE_CHECK_MS
}

export function shouldIdleUnload(
  lastUsedAt: number | undefined,
  inFlight: number,
  now: number,
  idleMs: number,
): boolean {
  if (inFlight > 0) return false
  if (!lastUsedAt) return true
  return now - lastUsedAt >= idleMs
}

export function inspectCommand(command: string, installPath?: string): PluginInspectResult {
  const cmd = command.trim()
  if (!cmd) return { ok: false, message: 'MCP command 为空' }
  if (installPath?.trim() && !existsSync(installPath.trim())) {
    return { ok: false, message: `安装目录不存在: ${installPath}` }
  }
  if (cmd.includes('/') || cmd.startsWith('.')) {
    if (!existsSync(cmd)) return { ok: false, message: `可执行文件不存在: ${cmd}` }
  }
  return { ok: true, message: '配置可启动（未拉起进程）' }
}

export function inspectStoredPlugin(stored: StoredPluginHubEntry): PluginInspectResult {
  if (stored.kind === 'mcp') {
    const cfg = stored.config as McpHubConfig
    return inspectCommand(cfg.command ?? '', cfg.installPath)
  }
  const path = (stored.config as SkillHubConfig).path?.trim()
  if (!path) return { ok: false, message: 'skill/plugin 路径为空' }
  if (!existsSync(path)) return { ok: false, message: `路径不存在: ${path}` }
  try {
    statSync(path)
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
  return { ok: true, message: '路径有效（无独立进程）' }
}

export function readDiscoveredTools(config: unknown): DiscoveredToolBrief[] {
  if (!config || typeof config !== 'object') return []
  const raw = (config as McpHubConfig).discoveredTools
  if (!Array.isArray(raw)) return []
  return raw
    .filter((x): x is DiscoveredToolBrief =>
      Boolean(x && typeof x === 'object' && typeof x.name === 'string'),
    )
    .map((x) => ({ name: x.name, description: x.description }))
}

export function withDiscoveredTools(
  config: McpHubConfig,
  tools: Array<Pick<ToolDefinition, 'name' | 'description'>>,
): McpHubConfig {
  return {
    ...config,
    discoveredTools: tools.map((t) => ({
      name: t.name,
      description: t.description,
    })),
  }
}
