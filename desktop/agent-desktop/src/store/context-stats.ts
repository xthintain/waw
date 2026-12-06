// 宿主上报的上下文计量 → store 的 `context-stats` 动作。
import type { TuiContextStats } from '../agent/tui-types'
import type { Action } from './actions'

/**
 * One conversation's context snapshot, as the store wants it.
 *
 * Three doors open a conversation body — the lazy load when the shell boots, the
 * `/resume` command, and the pre-run peek — and the host answers all three with
 * the same field. Mapping it in one place keeps the meter reading the same
 * numbers whichever door the conversation came in through: per-door copies
 * quietly dropped the prompt / tool / history split and the "waiting on
 * compaction" flag on every door but one.
 *
 * A stop without a snapshot is `null`, not a zeroed meter: zero is a claim about
 * a conversation, and the caller has none to make.
 */
export function contextStatsAction(
  sessionId: string,
  stats: TuiContextStats | null | undefined,
): Extract<Action, { type: 'context-stats' }> | null {
  if (!stats) return null
  return {
    type: 'context-stats',
    sessionId,
    stats: {
      ...(typeof stats.seq === 'number' ? { seq: stats.seq } : {}),
      usedTokens: stats.usedTokens,
      limitTokens: stats.limitTokens,
      thresholdTokens: stats.thresholdTokens,
      compressed: stats.compressed,
      ...(stats.compressing !== undefined ? { compressing: stats.compressing } : {}),
      ...(stats.blocking !== undefined ? { blocking: stats.blocking } : {}),
      ...(stats.phase !== undefined ? { phase: stats.phase } : {}),
      ...(typeof stats.beforeTokens === 'number' ? { beforeTokens: stats.beforeTokens } : {}),
      ...(typeof stats.savedTokens === 'number' ? { savedTokens: stats.savedTokens } : {}),
      ...(stats.reason !== undefined ? { reason: stats.reason } : {}),
      ...(stats.enabled !== undefined ? { enabled: stats.enabled } : {}),
      ...(stats.measured !== undefined ? { measured: stats.measured } : {}),
      ...(stats.promptTokens !== undefined ? { promptTokens: stats.promptTokens } : {}),
      ...(stats.toolTokens !== undefined ? { toolTokens: stats.toolTokens } : {}),
      ...(stats.historyTokens !== undefined ? { historyTokens: stats.historyTokens } : {}),
    },
  }
}
