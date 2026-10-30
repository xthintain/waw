import { useState, useSyncExternalStore } from 'react'
import {
  formatGoalStatusLabel,
  getGoalStoreVersion,
  goalWorkingObjective,
  readGoal,
  shouldShowGoalStatusBar,
  subscribeGoals,
} from '../slash/goal-store'
import { sessionOwnsRun, useDesktop } from '../store'
import { tuiGoalControl, type TuiGoalAction } from '../agent/tui-bridge'

/**
 * Web's GoalStatusBar, plus the capsule buttons the TUI host can act on.
 *
 * The TUI kernel owns the goal (its pursuit plugin emits `goal_updated`); the
 * shell renders the state it was handed and posts user intent to `POST /goal`,
 * whose effects come back through the same event. Which buttons show depends
 * on the state: awaiting_confirm confirms/activates, active/paused pause or
 * resume, anything live or stalled can be dropped.
 */
export function GoalStatusBar() {
  const { state, session } = useDesktop()
  useSyncExternalStore(subscribeGoals, getGoalStoreVersion)
  const goal = readGoal(session.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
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

  const send = async (action: TuiGoalAction) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      // The host says WHY a control was refused (goal module off, unknown
      // action); ignoring `ok` left the buttons showing the old state and the
      // user with no idea the click did nothing.
      const res = await tuiGoalControl(action, session.id)
      if (!res.ok) setError(res.message ?? 'Goal 控制未生效（host 拒绝）')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const buttons: Array<{ action: TuiGoalAction; label: string; title: string }> = []
  if (goal.status === 'awaiting_confirm' || goal.status === 'clarifying') {
    buttons.push({ action: 'activate', label: '确认并开始', title: '确认目标并进入续跑循环' })
  }
  if (goal.status === 'active' || goal.status === 'interrupted') {
    buttons.push({ action: 'pause', label: '暂停', title: '暂停自动续跑' })
  }
  if (goal.status === 'paused') {
    buttons.push({ action: 'resume', label: '继续', title: '恢复自动续跑' })
  }
  if (goal.status !== 'complete' && goal.status !== 'cleared') {
    buttons.push({ action: 'clear', label: '放弃', title: '清除该目标' })
  }

  return (
    <div className="goal-bar" data-testid="goal-status-bar" title={goalWorkingObjective(goal)}>
      <span className="goal-bar-label">Goal · {label}</span>
      <span className="goal-bar-objective">{goalWorkingObjective(goal)}</span>
      {goal.iterationCount > 0 ? (
        <span className="goal-bar-meta">· {goal.iterationCount} 轮</span>
      ) : null}
      {error ? (
        <span className="goal-bar-error" role="alert" title={error}>
          {error}
        </span>
      ) : null}
      {buttons.map((button) => (
        <button
          key={button.action}
          type="button"
          className="goal-bar-btn"
          disabled={busy}
          title={button.title}
          onClick={() => void send(button.action)}
        >
          {button.label}
        </button>
      ))}
    </div>
  )
}
