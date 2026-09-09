// Claude Code MCP：.mcp.json / mcpServers 命名 map（以及裸 map）。
// 复制自 agent-service@8cce5c34 business/plugin-hub/import/parse-claude-mcp.ts（fork）。
// 剪除面：
//   1) 日志：shared/logger → TUI layerLogger（经 ../../../logging/index.js，TUI 不直接依赖 pino）。
// 保留：extractMcpServersMap、parseClaudeMcpConfig 原样（非 Claude 形态 / JSON 非法返回 null）。
import { normalizeMcpServerEntry, type ParsedMcpCandidate } from './normalize-mcp-entry.js'
import { layerLogger } from '../../../logging/index.js'

const log = layerLogger('parse-claude-mcp', 'plugin', 'basic')

function extractMcpServersMap(parsed: unknown): Record<string, unknown> | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    return obj.mcpServers as Record<string, unknown>
  }
  // 裸 map：值均为对象且至少有一个像 MCP 条目
  const values = Object.values(obj)
  if (
    values.length > 0 &&
    values.every((v) => v && typeof v === 'object' && !Array.isArray(v)) &&
    values.some((v) => {
      const e = v as Record<string, unknown>
      return typeof e.command === 'string' || typeof e.url === 'string'
    })
  ) {
    return obj
  }
  return null
}

/** 解析 Claude MCP JSON 文本 → 候选列表；非 Claude 形态返回 null */
export function parseClaudeMcpConfig(
  content: string,
  env?: NodeJS.ProcessEnv,
): ParsedMcpCandidate[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return null
  }

  // WAW MCP_SERVERS 数组也可导入
  if (Array.isArray(parsed)) {
    const out: ParsedMcpCandidate[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        out.push({ ok: false, name: '?', reason: 'array item must be object' })
        continue
      }
      const row = item as Record<string, unknown>
      const name = String(row.name ?? '').trim()
      if (!name) {
        out.push({ ok: false, name: '?', reason: 'array item missing name' })
        continue
      }
      const { name: _n, ...rest } = row
      out.push(
        normalizeMcpServerEntry(name, rest, {
          descriptionPrefix: 'imported from MCP_SERVERS-like JSON',
          env,
        }),
      )
    }
    log.debug({ count: out.length, event: 'mcp_parse.array' }, 'claude-style array parsed')
    return out.length > 0 ? out : null
  }

  const map = extractMcpServersMap(parsed)
  if (!map) return null

  log.debug(
    { count: Object.keys(map).length, event: 'mcp_parse.map' },
    'claude mcpServers map parsed',
  )
  return Object.entries(map).map(([name, value]) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false as const, name, reason: 'server entry must be object' }
    }
    return normalizeMcpServerEntry(name, value as Record<string, unknown>, {
      descriptionPrefix: 'imported from Claude mcpServers',
      env,
    })
  })
}
