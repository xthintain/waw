import { useSyncExternalStore } from 'react'
import type { SessionGoal } from '@waw/shared-types'
import { useLiveRunsStore } from '../../stores/live-runs.store'
import {
  formatGoalStatusLabel,
  getGoalStoreVersion,
  goalWorkingObjective,
  readGoal,
  shouldShowGoalStatusBar,
  subscribeGoals,
} from '../../lib/slash/goal-store'

export function GoalStatusBar({
  sessionId,
  onResume,
  onConfirm,
}: {
  sessionId?: string | null
  onResume: () => void
  onConfirm: () => void
}) {
  useSyncExternalStore(subscribeGoals, getGoalStoreVersion)
  const runState = useLiveRunsStore((s) =>
    sessionId && sessionId !== 'new' ? s.stateFor(sessionId) : null,
  )
  const goal = readGoal(sessionId)
  if (!shouldShowGoalStatusBar(goal) || !goal) return null

  const running =
    runState === 'running' && (goal.status === 'active' || goal.status === 'clarifying')
  const stalledActive = goal.status === 'active' && runState !== 'running'
  const label = running
    ? goal.status === 'clarifying'
      ? '澄清中'
      : '进行中'
    : stalledActive
      ? '异常暂停'
      : formatGoalStatusLabel(goal)
  const showResume =
    goal.status === 'paused' ||
    goal.status === 'interrupted' ||
    stalledActive ||
    (goal.status === 'clarifying' && runState !== 'running')
  const showConfirm = goal.status === 'awaiting_confirm'

  return (
    <div
      className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-line)] bg-[var(--color-panel)] px-3 py-2 text-sm"
      data-testid="goal-status-bar"
    >
      <div className="min-w-0 flex-1 truncate" title={goalWorkingObjective(goal)}>
        <span className="mr-2 shrink-0 font-medium text-[var(--color-ink)]">Goal · {label}</span>
        <span className="text-[var(--color-ink-muted)]">{goalWorkingObjective(goal)}</span>
        {goal.iterationCount > 0 ? (
          <span className="ml-2 tabular-nums text-[var(--color-ink-muted)]">
            · {goal.iterationCount} 轮
          </span>
        ) : null}
      </div>
      {showResume ? (
        <button
          type="button"
          className="shrink-0 rounded-md bg-[var(--color-ok)] px-2.5 py-1 text-xs text-white"
          onClick={onResume}
        >
          恢复
        </button>
      ) : null}
      {showConfirm ? (
        <button
          type="button"
          className="shrink-0 rounded-md bg-[var(--color-ok)] px-2.5 py-1 text-xs text-white"
          onClick={onConfirm}
        >
          同意并开始
        </button>
      ) : null}
    </div>
  )
}

export function goalBarVisible(goal: SessionGoal | null): boolean {
  return shouldShowGoalStatusBar(goal)
}
