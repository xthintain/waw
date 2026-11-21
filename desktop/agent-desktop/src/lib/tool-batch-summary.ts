/**
 * 折叠工具栏的摘要行：原始工具名 + 模型的 description。
 *
 * 一个批次里连续的工具共用一行；折叠时只读前两条，其余以 `+n` 计数。
 * 这里只决定「读哪两段文字」，排版与截断在 tool-batch.css。
 */
import type { ToolCard } from '../types'

export const BATCH_SUMMARY_LIMIT = 2

export interface BatchAct {
  id: string
  name: string
  description: string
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

export function batchSummary(
  tools: ToolCard[],
  limit = BATCH_SUMMARY_LIMIT,
): { shown: BatchAct[]; extra: number } {
  const acts = tools.map(actOf)
  const shown = acts.slice(0, Math.max(0, limit))
  return { shown, extra: acts.length - shown.length }
}
