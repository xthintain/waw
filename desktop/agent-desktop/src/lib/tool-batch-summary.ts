/**
 * 折叠工具栏的摘要行：最新一次调用的原始工具名 + 模型的 description。
 *
 * 一个批次里连续的工具共用一行；折叠时只说最后发生的那个调用，之前的
 * 以 `+n` 计数。这里只决定「读哪段文字」，排版与截断在 tool-batch.css。
 */
import type { ToolCard } from '../types'

export interface BatchAct {
  id: string
  name: string
  description: string
}

export interface BatchSummary {
  /** The newest call in the batch — what the collapsed bar is describing. */
  latest: BatchAct | null
  /** Calls before it, behind the count. */
  extra: number
}

export type BatchTone = 'run' | 'err' | 'ok'

/**
 * The badge follows the call the bar names: an earlier failure must not outlive
 * the call that replaced it. A call still in flight outranks the newest one —
 * parallel calls settle out of order, and the bar must not say "done" while
 * something is still running.
 */
export function batchTone(tools: ToolCard[]): BatchTone {
  if (tools.some((tool) => tool.status === 'running')) return 'run'
  return tools.at(-1)?.status === 'error' ? 'err' : 'ok'
}

/** One line, model's words preferred, the call's args as a last resort. */
export function actDescription(tool: ToolCard): string {
  const description = tool.description.trim().replace(/\s+/g, ' ')
  if (description) return description
  return tool.args.trim().replace(/\s+/g, ' ').slice(0, 120)
}

export function actOf(tool: ToolCard): BatchAct {
  return { id: tool.id, name: tool.name, description: actDescription(tool) }
}

export function batchSummary(tools: ToolCard[]): BatchSummary {
  const last = tools.at(-1)
  return {
    latest: last ? actOf(last) : null,
    extra: Math.max(0, tools.length - 1),
  }
}
