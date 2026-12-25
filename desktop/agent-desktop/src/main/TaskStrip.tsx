import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  getTasksVersion,
  hasFreshSettlements,
  markTasksSeen,
  sessionTasks,
  subscribeTasks,
} from '../agent/task-store'
import { openTaskPanel } from '../agent/task-panel-store'
import { commandLine, formatTaskAge, taskElapsed, taskTone } from '../lib/task-format'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'

/**
 * The conversation's background tasks, one line above the run status.
 *
 * Renders nothing when the conversation has no tasks, so a chat that never
 * detaches anything looks exactly as it did. A running row ticks every second;
 * a settled one is highlighted until the panel has been opened (the marker is
 * local — the host's `delivered` answers a different question: whether the
 * *model* read the result).
 */
export function TaskStrip({ compact = false }: { compact?: boolean }) {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeTasks, getTasksVersion, getTasksVersion)
  const rows = sessionTasks(session.id)
  const running = rows.filter((task) => task.status === 'running')
  const fresh = rows.length > 0 && hasFreshSettlements(session.id)
  const [now, setNow] = useState(() => Date.now())

  // Only while something runs: a settled strip must not re-render every second.
  useEffect(() => {
    if (running.length === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [running.length])

  if (rows.length === 0) return <UiSlot id="chat.tasks" />
  const shown = rows.slice(0, compact ? 1 : 3)
  const title = running.length > 0 ? `${running.length} 个后台任务` : '后台任务'
  const open = () => {
    markTasksSeen(session.id)
    openTaskPanel()
  }

  return (
    <UiSlot id="chat.tasks">
      <div className="bgt-strip" data-compact={compact ? '1' : '0'} data-fresh={fresh ? '1' : '0'}>
        <button
          type="button"
          className="bgt-strip-open"
          onClick={open}
          title="查看后台任务与输出"
          aria-label={`${title}，共 ${rows.length} 个，查看详情`}
        >
          <span
            className="bgt-strip-spin"
            data-run={running.length > 0 ? '1' : '0'}
            aria-hidden="true"
          >
            ⟳
          </span>
          <span className="bgt-strip-title">{title}</span>
          <span className="bgt-strip-rows">
            {shown.map((task) => (
              <span key={task.id} className="bgt-strip-row" data-tone={taskTone(task.status)}>
                <i className="bgt-dot" data-tone={taskTone(task.status)} aria-hidden="true" />
                <code>{commandLine(task.command, compact ? 28 : 42)}</code>
                <span className="bgt-strip-age">{formatTaskAge(taskElapsed(task, now))}</span>
              </span>
            ))}
            {rows.length > shown.length ? (
              <span className="bgt-strip-more">+{rows.length - shown.length}</span>
            ) : null}
          </span>
          <span className="bgt-strip-go" aria-hidden="true">
            查看
          </span>
        </button>
      </div>
    </UiSlot>
  )
}
