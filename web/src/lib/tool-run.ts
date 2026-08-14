// 工具执行 UI 状态（与 WS tool_call / tool_result 对齐）。
import type { CallToolResult } from '@waw/shared-types'

export type ToolRunStatus = 'running' | 'success' | 'error'

export interface ToolRun {
  callId: string
  tool: string
  args: unknown
  status: ToolRunStatus
  result?: CallToolResult
  startedAt: number
  finishedAt?: number
}

export function createToolRun(callId: string, tool: string, args: unknown): ToolRun {
  return { callId, tool, args, status: 'running', startedAt: Date.now() }
}

export function finishToolRun(run: ToolRun, result: CallToolResult): ToolRun {
  return {
    ...run,
    status: result.isError ? 'error' : 'success',
    result,
    finishedAt: Date.now(),
  }
}

export interface ParsedShellOutput {
  exitCode?: number | null
  timedOut?: boolean
  truncated?: boolean
  stdout?: string
  stderr?: string
  hint?: string
}

/** shell_exec / browser_use 等返回 JSON 文本时的结构化解析 */
export function parseToolResultJson(text: string): ParsedShellOutput | null {
  try {
    const parsed = JSON.parse(text) as ParsedShellOutput
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      ('stdout' in parsed || 'stderr' in parsed)
    ) {
      return parsed
    }
  } catch {
    // 非 JSON
  }
  return null
}

export function extractActionDescription(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null
  const raw = (args as Record<string, unknown>).description
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  return trimmed
}

/** 卡片标题旁命令展示的最大字符数（超出省略） */
export const SHELL_COMMAND_PREVIEW_MAX = 48

export function truncateCommandPreview(command: string, max = SHELL_COMMAND_PREVIEW_MAX): string {
  if (command.length <= max) return command
  return `${command.slice(0, max)}…`
}

/** shell_exec 的完整 command（展开参数用）；标题预览请再 truncateCommandPreview。 */
export function extractShellCommand(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null
  const raw = (args as Record<string, unknown>).command
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/\s+/g, ' ')
  if (!trimmed || isJsonDebrisLine(trimmed)) return null
  return trimmed
}

export function toolCategory(
  tool: string,
): 'install' | 'shell' | 'browser' | 'network' | 'default' {
  if (tool === 'install_plugin') return 'install'
  if (tool === 'shell_exec') return 'shell'
  if (tool === 'browser_use') return 'browser'
  if (tool === 'http_fetch') return 'network'
  return 'default'
}

export function formatDurationMs(startedAt: number, finishedAt?: number): string {
  if (!finishedAt) return '…'
  const ms = finishedAt - startedAt
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function firstResultText(result: CallToolResult): string {
  const first = result.content[0]
  if (!first) return ''
  if (first.type === 'text' && typeof first.text === 'string') return first.text
  if (first.type === 'json') return JSON.stringify(first.json)
  return JSON.stringify(first)
}

/** `{` / `[` / `}` 等 JSON 碎片，不能当作可读摘要。 */
export function isJsonDebrisLine(s: string): boolean {
  const t = s.trim()
  if (!t) return true
  if (t === '{' || t === '}' || t === '[' || t === ']' || t === '},' || t === '],') return true
  if (/^[{}],:\s"]+$/.test(t) && t.length <= 4) return true
  return false
}

function summarizeParsedObject(obj: unknown): string | null {
  if (obj == null) return null
  if (typeof obj === 'string') return obj.trim().slice(0, 48) || null
  if (typeof obj === 'number' || typeof obj === 'boolean') return String(obj)
  if (Array.isArray(obj)) return `共 ${obj.length} 项`
  if (typeof obj !== 'object') return null
  const o = obj as Record<string, unknown>
  if (typeof o.stdout === 'string' || typeof o.stderr === 'string' || 'exitCode' in o) {
    const line = String(o.stdout || o.stderr || '')
      .trim()
      .split('\n')
      .find((l) => !isJsonDebrisLine(l))
    const exit = o.exitCode !== undefined && o.exitCode !== null ? `exit ${String(o.exitCode)}` : ''
    if (exit && line) return `${exit} · ${line.slice(0, 36)}`
    return exit || (line ? line.slice(0, 44) : null)
  }
  if (typeof o.query === 'string') return `搜索 ${o.query}`.slice(0, 48)
  if (Array.isArray(o.hits)) return `${o.hits.length} 条结果`
  if (typeof o.name === 'string') return String(o.name).slice(0, 48)
  if (typeof o.status === 'string') {
    const name = typeof o.name === 'string' ? o.name : ''
    return `${name ? `${name} · ` : ''}${o.status}`.slice(0, 48)
  }
  const keys = Object.keys(o).slice(0, 4)
  return keys.length > 0 ? `含 ${keys.join('、')}` : null
}

/** 卡片折叠时在标题行展示的输出摘要（一行）。 */
export function resultPreviewText(tool: string, result: CallToolResult): string | null {
  const text = firstResultText(result).trim()
  if (!text || isJsonDebrisLine(text)) return null

  if (tool === 'shell_exec' || tool === 'browser_use') {
    const parsed = parseToolResultJson(text)
    if (parsed) {
      const line =
        (parsed.stdout || parsed.stderr || '')
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .find((l) => l && !isJsonDebrisLine(l)) ?? ''
      const exit =
        parsed.exitCode !== undefined && parsed.exitCode !== null ? `exit ${parsed.exitCode}` : ''
      if (exit && line) return `${exit} · ${line.slice(0, 36)}`
      return exit || line.slice(0, 44) || null
    }
  }

  // pretty-printed JSON：首行常是 `{` / `[`
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return summarizeParsedObject(JSON.parse(text))
    } catch {
      const line = text
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !isJsonDebrisLine(l))
      return line?.replace(/^"+|"+,?$/g, '').slice(0, 48) ?? null
    }
  }

  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !isJsonDebrisLine(l))
  return line?.slice(0, 44) ?? null
}
