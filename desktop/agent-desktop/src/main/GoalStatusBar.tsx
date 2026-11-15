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
import { tuiGoalControl, type TuiGoalAction } from '../agent/tui-host-api'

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
  const { state, session, startHostTurn } = useDesktop()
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
      if (!res.ok) {
        setError(res.message ?? 'Goal 控制未生效（host 拒绝）')
        return
      }
      // 恢复/同意并开始 has no chat turn behind it. The host answers with the
      // prompt that should start the loop; sending it from here keeps the run's
      // requestId in this client, like every other turn.
      if (res.followUp) startHostTurn(session.id, res.followUp.prompt, res.followUp.display)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  // Web's GoalStatusBar buttons, per state: only a confirmed objective gets
  // 「同意并开始」; a goal that is still clarifying, paused, interrupted or
  // stalled is resumed. Resuming a clarifying goal re-runs the clarify turn
  // instead of activating an objective the user has not agreed to yet.
  const buttons: Array<{ action: TuiGoalAction; label: string; title: string }> = []
  if (goal.status === 'awaiting_confirm') {
    buttons.push({ action: 'activate', label: '同意并开始', title: '确认目标并进入续跑循环' })
  }
  if (
    goal.status === 'paused' ||
    goal.status === 'interrupted' ||
    stalledActive ||
    (goal.status === 'clarifying' && !running)
  ) {
    buttons.push({ action: 'resume', label: '恢复', title: '恢复自动续跑' })
  }
  if (goal.status === 'active' && running) {
    buttons.push({ action: 'pause', label: '暂停', title: '暂停自动续跑' })
  }
  if (goal.status !== 'complete' && goal.status !== 'cleared') {
    buttons.push({ action: 'clear', label: '放弃', title: '清除该目标' })
  }

  return (
    <div
      className="goal-capsule"
      data-testid="goal-status-bar"
      data-status={goal.status}
      title={goalWorkingObjective(goal)}
    >
      <span className="goal-capsule-dot" aria-hidden />
      <span className="goal-capsule-state">{label}</span>
      <span className="goal-capsule-objective">{goalWorkingObjective(goal)}</span>
      {goal.iterationCount > 0 ? (
        <span className="goal-capsule-meta">{goal.iterationCount} 轮</span>
      ) : null}
      {error ? (
        <span className="goal-capsule-error" role="alert" title={error}>
          {error}
        </span>
      ) : null}
      {buttons.map((button) => (
        <button
          key={button.action}
          type="button"
          className="goal-capsule-btn"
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
