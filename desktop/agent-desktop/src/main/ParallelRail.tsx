/**
 * The right-edge block rail: one square per parallel child of this conversation.
 *
 * It is deliberately outside the transcript's flow — the main chat does not
 * grow a new row every time a child starts, and the rail stays visible while
 * the user scrolls. Clicking a block opens the child's own conversation.
 */
import { useEffect, useSyncExternalStore } from 'react'
import {
  getParallelTasks,
  hydrateParallel,
  markParallelSeen,
  openParallel,
  parallelSnapshot,
  subscribeParallel,
} from '../agent/parallel-store'
import { isTuiHostConnected, tuiSeenParallel } from '../agent/tui-host-api'
import { useDesktop } from '../store'

const STATUS_LABEL: Record<string, string> = {
  starting: '启动中',
  running: '运行中',
  waiting_lock: '等锁',
  awaiting_hitl: '等确认',
  done: '已完成',
  failed: '失败',
  interrupted: '已中断',
}

export function ParallelRail() {
  const { session } = useDesktop()
  // Subscribe for re-render; the getter returns the current list.
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  const tasks = getParallelTasks(session.id)

  useEffect(() => {
    if (isTuiHostConnected()) void hydrateParallel(session.id)
  }, [session.id])

  if (tasks.length === 0) return null

  return (
    <aside className="parallel-rail" aria-label="并行会话">
      <div className="parallel-rail-count" title={`${tasks.length} 个并行会话`}>
        {tasks.length}
      </div>
      {tasks.map((task) => {
        const busy =
          task.status === 'running' || task.status === 'starting' || task.status === 'waiting_lock'
        return (
          <button
            key={task.id}
            type="button"
            className="parallel-block"
            data-status={task.status}
            data-busy={busy ? '1' : '0'}
            data-seen={task.seen ? '1' : '0'}
            title={`${task.title} · ${STATUS_LABEL[task.status] ?? task.status}`}
            aria-label={`${task.title}，${STATUS_LABEL[task.status] ?? task.status}`}
            onClick={() => {
              openParallel(task.id)
              if (!task.seen) {
                markParallelSeen(task.id)
                if (isTuiHostConnected()) void tuiSeenParallel(task.id)
              }
            }}
          >
            <span className="parallel-dot" aria-hidden />
            <span className="parallel-block-tip" aria-hidden>
              <span className="parallel-block-title">{task.title.replace(/^并行 · /, '')}</span>
              {task.files.length > 0 ? (
                <span className="parallel-block-files">{task.files.length}</span>
              ) : null}
            </span>
          </button>
        )
      })}
    </aside>
  )
}
