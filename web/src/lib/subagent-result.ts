// `cmd::subagent` 工具结果解析：把工具返回的 JSON 变成卡片模型。
// 前台：{ count, results:[{id,ok,text?,error?}] }
// 后台派发：{ action:'run', background:true, runId, submitted:true, count }
// 查询：{ action:'status'|'wait', runId, status, results?, error? }
// 解析失败（非 JSON / 历史截断）时返回 null，调用方回落到通用工具卡。
import type { CallToolResult } from '@waw/shared-types'

export interface SubagentResultItem {
  id: string
  ok: boolean
  text?: string
  error?: string
}

export interface SubagentOutcome {
  kind: 'results' | 'submitted' | 'status'
  /** 派发的任务数（后台提交时 results 还没有） */
  count: number
  results: SubagentResultItem[]
  runId?: string
  status?: string
  error?: string
}

export function isSubagentTool(tool: string): boolean {
  return tool === 'cmd::subagent' || tool === 'subagent'
}

export function parseSubagentResult(result: CallToolResult | undefined): SubagentOutcome | null {
  const text = extractText(result)
  if (!text.trim()) return null
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const o = data as Record<string, unknown>

  const results = Array.isArray(o.results)
    ? o.results.map(toItem).filter((item): item is SubagentResultItem => item !== null)
    : []
  const runId = typeof o.runId === 'string' && o.runId.trim() ? o.runId.trim() : undefined
  const status = typeof o.status === 'string' ? o.status : undefined
  const error = typeof o.error === 'string' && o.error.trim() ? o.error.trim() : undefined
  const count = typeof o.count === 'number' && Number.isFinite(o.count) ? o.count : results.length

  if (o.submitted === true || (o.background === true && runId)) {
    return { kind: 'submitted', count, results, runId, status, error }
  }
  if (status) return { kind: 'status', count, results, runId, status, error }
  if (results.length > 0 || typeof o.count === 'number') {
    return { kind: 'results', count, results, runId, status, error }
  }
  return null
}

function toItem(value: unknown): SubagentResultItem | null {
  if (!value || typeof value !== 'object') return null
  const o = value as Record<string, unknown>
  const id = typeof o.id === 'string' ? o.id : ''
  if (!id && typeof o.text !== 'string' && typeof o.error !== 'string') return null
  return {
    id: id || 'task',
    ok: o.ok !== false,
    ...(typeof o.text === 'string' ? { text: o.text } : {}),
    ...(typeof o.error === 'string' ? { error: o.error } : {}),
  }
}

function extractText(result: CallToolResult | undefined): string {
  if (!result?.content?.length) return ''
  return result.content
    .map((part) => {
      if (part.type === 'text' && typeof part.text === 'string') return part.text
      if (part.type === 'json') return JSON.stringify(part.json) ?? ''
      return ''
    })
    .filter(Boolean)
    .join('\n')
}
