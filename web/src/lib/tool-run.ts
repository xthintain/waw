// 工具执行 UI 状态（与 WS tool_call / tool_result 对齐）。
import type { CallToolResult } from '@waw/shared-types'
import { toolCapability } from './tool-catalog'

export type ToolRunStatus = 'running' | 'success' | 'error'

export interface ToolRun {
  callId: string
  tool: string
  args: unknown
  status: ToolRunStatus
  result?: CallToolResult
  startedAt: number
  finishedAt?: number
  /** sync/history 瘦身后的结果截断标记 */
  truncated?: boolean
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

export function formatDurationMs(startedAt: number, finishedAt?: number): string {
  if (!finishedAt) return '…'
  const totalSec = Math.max(0, Math.floor((finishedAt - startedAt) / 1000))
  if (totalSec < 60) return `${totalSec}s`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

/**
 * 工具参数展示：shell 类用原文 command（避免 JSON.stringify 把 " 显示成 \" 造成「转义未修」错觉）。
 */
export function formatToolArgsDisplay(tool: string, args: unknown): string {
  const cap = toolCapability(tool)
  if (cap.isShell && args && typeof args === 'object' && !Array.isArray(args)) {
    const record = args as Record<string, unknown>
    const lines: string[] = []
    if (typeof record.command === 'string') {
      lines.push('command:', record.command)
    }
    if (typeof record.description === 'string' && record.description.trim()) {
      if (lines.length) lines.push('')
      lines.push('description:', record.description.trim())
    }
    if (typeof record.cwd === 'string' && record.cwd.trim()) {
      if (lines.length) lines.push('')
      lines.push('cwd:', record.cwd.trim())
    }
    const known = new Set(['command', 'description', 'cwd'])
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(record)) {
      if (!known.has(k)) rest[k] = v
    }
    if (Object.keys(rest).length > 0) {
      if (lines.length) lines.push('')
      lines.push(formatJson(rest))
    }
    if (lines.length > 0) return lines.join('\n')
  }
  if (cap.isPatch && args && typeof args === 'object' && !Array.isArray(args)) {
    const record = args as Record<string, unknown>
    const patch = typeof record.patch === 'string' ? record.patch : ''
    if (patch) {
      const rest: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(record)) {
        if (k !== 'patch') rest[k] = v
      }
      const extra = Object.keys(rest).length > 0 ? `\n${formatJson(rest)}` : ''
      return `patch:\n${patch}${extra}`
    }
  }
  return formatJson(args)
}

/** `{` / `[` / `}` 等 JSON 碎片，不能当作可读摘要。 */
export function isJsonDebrisLine(s: string): boolean {
  const t = s.trim()
  if (!t) return true
  if (t === '{' || t === '}' || t === '[' || t === ']' || t === '},' || t === '],') return true
  if (/^[{}],:\s"]+$/.test(t) && t.length <= 4) return true
  return false
}
