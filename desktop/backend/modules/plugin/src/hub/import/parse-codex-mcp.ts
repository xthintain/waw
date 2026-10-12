// Codex CLI MCP：config.toml 中 [mcp_servers.*]（忽略 plugins.*.mcp_servers 策略表）。
import { parse as parseToml } from 'smol-toml'
import { normalizeMcpServerEntry, type ParsedMcpCandidate } from './normalize-mcp-entry'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('parse-codex-mcp', 'plugin', 'basic')

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, unknown>
}

/** 解析 Codex TOML → 候选；非 TOML / 无 mcp_servers 返回 null */
export function parseCodexMcpConfig(
  content: string,
  env?: NodeJS.ProcessEnv,
): ParsedMcpCandidate[] | null {
  let parsed: unknown
  try {
    parsed = parseToml(content)
  } catch {
    return null
  }

  const root = asRecord(parsed)
  if (!root) return null

  const servers = asRecord(root.mcp_servers)
  if (!servers || Object.keys(servers).length === 0) return null

  log.debug(
    { count: Object.keys(servers).length, event: 'mcp_parse.codex' },
    'codex mcp_servers parsed',
  )
  return Object.entries(servers).map(([name, value]) => {
    const entry = asRecord(value)
    if (!entry) {
      return { ok: false as const, name, reason: 'server entry must be table' }
    }
    return normalizeMcpServerEntry(name, entry, {
      descriptionPrefix: 'imported from Codex mcp_servers',
      env,
    })
  })
}
