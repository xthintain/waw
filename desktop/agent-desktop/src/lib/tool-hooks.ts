import type { ToolHookReport } from '@waw/shared-types'
import type { ToolCard } from '../types'

export type HookBadge = {
  tone: 'fail' | 'pass'
  label: string
  /** Full report lines, for the badge tooltip. */
  title: string
}

function reportLine(report: ToolHookReport): string {
  return `${report.name}: ${report.summary}`
}

/**
 * Summary of every guard report in a closed tool batch.
 *
 * The batch head is the only thing visible while tools are collapsed, so a
 * guard that found a problem has to reach it: the chips themselves live inside
 * the card, one click deeper. Failures (or an injected block) win over passes;
 * a batch with no reports shows nothing at all.
 */
export function batchHookBadge(tools: readonly ToolCard[]): HookBadge | null {
  let total = 0
  const failed: ToolHookReport[] = []
  for (const tool of tools) {
    for (const report of tool.hooks ?? []) {
      total += 1
      if (report.status === 'fail' || report.inject) failed.push(report)
    }
  }
  if (total === 0) return null
  if (failed.length > 0) {
    return {
      tone: 'fail',
      label: `Hook ${failed.length} 问题`,
      title: failed.map(reportLine).join('\n'),
    }
  }
  return { tone: 'pass', label: `Hook ${total} 通过`, title: '代码守卫全部通过' }
}
