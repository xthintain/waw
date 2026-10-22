// 将 Claude / Codex 原始 MCP 条目规范化为可安装候选（stdio）或跳过原因。
import type { InstallPluginRequest, McpHubConfig } from '@desktop/shared-types'
import { expandEnvRecord, expandEnvTemplates } from './expand-env'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('normalize-mcp-entry', 'plugin', 'basic')

export type ParsedMcpCandidate =
  | {
      ok: true
      name: string
      request: InstallPluginRequest
    }
  | {
      ok: false
      name: string
      reason: string
    }

function asStringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
    else if (v != null) out[k] = String(v)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function asStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return raw.map((x) => String(x))
}

/**
 * Claude / Codex 通用字段 → InstallPluginRequest（仅 stdio）。
 * HTTP/SSE/url 返回 skipped。
 */
export function normalizeMcpServerEntry(
  name: string,
  raw: Record<string, unknown>,
  opts?: { descriptionPrefix?: string; env?: NodeJS.ProcessEnv },
): ParsedMcpCandidate {
  const id = String(name ?? '').trim()
  if (!id) return { ok: false, name: String(name), reason: 'empty server name' }

  if (raw.enabled === false) {
    log.debug({ name: id, event: 'mcp_entry.disabled' }, 'mcp entry disabled')
    return { ok: false, name: id, reason: 'disabled (enabled=false)' }
  }

  const typeRaw = String(raw.type ?? '')
    .trim()
    .toLowerCase()
  const url = typeof raw.url === 'string' ? raw.url.trim() : ''
  const isHttp =
    Boolean(url) ||
    typeRaw === 'http' ||
    typeRaw === 'sse' ||
    typeRaw === 'streamable-http' ||
    typeRaw === 'streamable_http'

  if (isHttp) {
    return {
      ok: false,
      name: id,
      reason: `unsupported transport (${typeRaw || 'url'}); only stdio MCP can be imported`,
    }
  }

  const commandRaw = typeof raw.command === 'string' ? raw.command.trim() : ''
  if (!commandRaw) {
    return { ok: false, name: id, reason: 'missing command (stdio required)' }
  }

  const envBag = opts?.env ?? process.env
  const command = expandEnvTemplates(commandRaw, envBag)
  const args = asStringArray(raw.args)?.map((a) => expandEnvTemplates(a, envBag))
  const env = expandEnvRecord(asStringRecord(raw.env), envBag)

  const config: McpHubConfig = {
    command,
    args,
    env,
    installSource: 'manual',
  }

  const prefix = opts?.descriptionPrefix ?? 'imported MCP'
  log.debug({ name: id, event: 'mcp_entry.normalized' }, 'mcp entry normalized to stdio')
  return {
    ok: true,
    name: id,
    request: {
      kind: 'mcp',
      name: id,
      description: `${prefix}: ${id}`,
      config,
    },
  }
}
