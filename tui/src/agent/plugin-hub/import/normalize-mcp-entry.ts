// 将 Claude / Codex 原始 MCP 条目规范化为可安装候选（stdio）或跳过原因。
// 复制自 agent-service@8cce5c34 business/plugin-hub/import/normalize-mcp-entry.ts（fork）。
// 剪除面：
//   1) 日志：shared/logger → TUI layerLogger（经 ../../../logging/index.js，TUI 不直接依赖 pino）。
//   2) 候选形状：web 版候选为 { ok, name, request: InstallPluginRequest }（command/args/env 嵌在
//      request.config 内）；本仓库 Task 6 计划测试要求候选顶层直接携带 command/args/env
//      （parseClaudeMcpConfig/parseCodexMcpConfig 测试 toMatchObject 顶层字段），故 TUI 剪掉
//      request 包装，顶层字段即规范化结果（kind 恒 'mcp'、description 保留前缀），Task 7
//      importFromConfig 直接消费这些字段。
// 保留：ParsedMcpCandidate 的 ok/name/reason 判别语义、asStringRecord/asStringArray、
//       normalizeMcpServerEntry 的 stdio 分流（HTTP/SSE/url skipped、enabled=false skipped、
//       缺 command skipped）与 env 展开逻辑（经 expand-env）。
import { expandEnvRecord, expandEnvTemplates } from './expand-env.js'
import { layerLogger } from '../../../logging/index.js'

const log = layerLogger('normalize-mcp-entry', 'plugin', 'basic')

export type ParsedMcpCandidate =
  | {
      ok: true
      name: string
      description: string
      command: string
      args?: string[]
      env?: Record<string, string>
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
 * Claude / Codex 通用字段 → 规范化候选（仅 stdio）。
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

  const prefix = opts?.descriptionPrefix ?? 'imported MCP'
  log.debug({ name: id, event: 'mcp_entry.normalized' }, 'mcp entry normalized to stdio')
  return {
    ok: true,
    name: id,
    description: `${prefix}: ${id}`,
    command,
    args,
    env,
  }
}
