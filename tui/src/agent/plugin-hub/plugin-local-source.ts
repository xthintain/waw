// 本地插件目录元数据解析（纯函数）：plugin manifest / .mcp.json / 路径树判定。
// 自 agent-service@8cce5c34 business/plugin-hub/plugin-hub.service.ts 的模块级 helper fork
// （readPluginManifest 原样 + readMcpJsonConfig/isPathInside 为 TUI installLocalDir 补充），
// 与 plugin-hub.ts 服务类分离（Q9 单一职责；服务类超 800 行评估后拆分）。
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import type { McpHubConfig } from '@waw/shared-types'

/**
 * 读取宿主目录 plugin manifest（.claude-plugin/plugin.json / plugin.json / plugins.json）。
 * 命中则视为 plugin（聚合多个子 skill 为一本书）。
 */
export function readPluginManifest(dir: string): { name?: string; description?: string } | null {
  const candidates = [
    join(dir, '.claude-plugin', 'plugin.json'),
    join(dir, 'plugin.json'),
    join(dir, 'plugins.json'),
  ]
  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const d = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
      return {
        name: typeof d.name === 'string' ? d.name : undefined,
        description: typeof d.description === 'string' ? d.description : undefined,
      }
    } catch {
      return null
    }
  }
  return null
}

/** child 是否位于 parent 目录树内（含自身）。 */
export function isPathInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 读取本地目录 .mcp.json（mcpServers map 或单 server 对象）→ MCP 配置。 */
export function readMcpJsonConfig(dir: string): McpHubConfig | null {
  const p = join(dir, '.mcp.json')
  if (!existsSync(p)) return null
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>
    const serversRaw = raw.mcpServers
    const servers: unknown[] =
      serversRaw && typeof serversRaw === 'object' && !Array.isArray(serversRaw)
        ? Object.values(serversRaw as Record<string, unknown>)
        : [raw]
    const first = servers.find(
      (s): s is Record<string, unknown> =>
        Boolean(s && typeof s === 'object' && !Array.isArray(s)) &&
        typeof (s as Record<string, unknown>).command === 'string',
    )
    if (!first) return null
    const command = String(first.command ?? '').trim()
    if (!command) return null
    const envRaw = first.env
    const env: Record<string, string> = {}
    if (envRaw && typeof envRaw === 'object' && !Array.isArray(envRaw)) {
      for (const [k, v] of Object.entries(envRaw as Record<string, unknown>)) {
        env[k] = String(v)
      }
    }
    return {
      command,
      args: Array.isArray(first.args) ? first.args.map((x) => String(x)) : [],
      env,
    }
  } catch {
    return null
  }
}
