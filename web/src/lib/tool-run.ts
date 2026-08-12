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
  return trimmed.slice(0, 6)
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

/** 卡片折叠时在标题行展示的输出摘要（一行）。 */
export function resultPreviewText(tool: string, result: CallToolResult): string | null {
  const text = firstResultText(result).trim()
  if (!text) return null

  if (tool === 'shell_exec' || tool === 'browser_use') {
    const parsed = parseToolResultJson(text)
    if (parsed) {
      const line = (parsed.stdout || parsed.stderr || '').trim().split('\n').find(Boolean) ?? ''
      const exit =
        parsed.exitCode !== undefined && parsed.exitCode !== null ? `exit ${parsed.exitCode}` : ''
      if (exit && line) return `${exit} · ${line.slice(0, 36)}`
      return exit || line.slice(0, 44) || null
    }
  }

  return text.split('\n').find(Boolean)?.slice(0, 44) ?? null
}
