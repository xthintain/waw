/**
 * Nested sidebar rows for a main conversation's parallel children.
 *
 * They are indented under the main row and open the drawer, not a top-level
 * chat: the child is a secondary record, and clicking it must not move the
 * app's active session (the desktop's composer is bound to the parent).
 */
import { useSyncExternalStore } from 'react'
import {
  getParallelTasks,
  openParallel,
  parallelSnapshot,
  subscribeParallel,
} from '../agent/parallel-store'

const STATUS_LABEL: Record<string, string> = {
  starting: '启动中',
  running: '运行中',
  waiting_lock: '等锁',
  awaiting_hitl: '等确认',
  done: '完成',
  failed: '失败',
  interrupted: '中断',
}

export function ParallelSessionRows({ parentId }: { parentId: string }) {
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  const tasks = getParallelTasks(parentId)
  if (tasks.length === 0) return null
  return (
    <div className="parallel-side-rows" role="group" aria-label="并行会话">
      {tasks.map((task) => {
        const busy =
          task.status === 'running' ||
          task.status === 'starting' ||
          task.status === 'waiting_lock' ||
          task.status === 'awaiting_hitl'
        return (
          <button
            key={task.id}
            type="button"
            className="parallel-side-row"
            data-status={task.status}
            data-seen={task.seen ? '1' : '0'}
            title={`${task.title} · ${STATUS_LABEL[task.status] ?? task.status}`}
            onClick={() => openParallel(task.id)}
          >
            <span className={busy ? 'parallel-side-dot busy' : 'parallel-side-dot'} aria-hidden />
            <span className="parallel-side-title">{task.title}</span>
            <span className="parallel-side-status">{STATUS_LABEL[task.status] ?? task.status}</span>
          </button>
        )
      })}
    </div>
  )
}
