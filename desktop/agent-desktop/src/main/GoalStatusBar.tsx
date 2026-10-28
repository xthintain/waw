import { useSyncExternalStore } from 'react'
import {
  formatGoalStatusLabel,
  getGoalStoreVersion,
  goalWorkingObjective,
  readGoal,
  shouldShowGoalStatusBar,
  subscribeGoals,
} from '../slash/goal-store'
import { sessionOwnsRun, useDesktop } from '../store'

/**
 * Web's GoalStatusBar. The TUI kernel owns the goal (its pursuit plugin emits
 * `goal_updated`); this shell only renders the state it was handed, so the bar
 * has no resume/confirm buttons the host could not act on.
 */
export function GoalStatusBar() {
  const { state, session } = useDesktop()
  useSyncExternalStore(subscribeGoals, getGoalStoreVersion)
  const goal = readGoal(session.id)
  if (!goal || !shouldShowGoalStatusBar(goal)) return null

  const running =
    sessionOwnsRun(state, session.id) && (goal.status === 'active' || goal.status === 'clarifying')
  const stalledActive = goal.status === 'active' && !running
  const label = running
    ? goal.status === 'clarifying'
      ? '澄清中'
      : '进行中'
    : stalledActive
      ? '异常暂停'
      : formatGoalStatusLabel(goal)

  return (
    <div className="goal-bar" data-testid="goal-status-bar" title={goalWorkingObjective(goal)}>
      <span className="goal-bar-label">Goal · {label}</span>
      <span className="goal-bar-objective">{goalWorkingObjective(goal)}</span>
      {goal.iterationCount > 0 ? (
        <span className="goal-bar-meta">· {goal.iterationCount} 轮</span>
      ) : null}
    </div>
  )
}
