/**
 * The merged half of a parallel child, drawn inside the main transcript.
 *
 * Only a summary and the file names merge; the child's tool history stays in
 * its own JSONL and in the drawer. That is what keeps the main conversation's
 * context from growing by a second conversation's worth of tool output.
 */
import { useSyncExternalStore } from 'react'
import {
  dismissParallelCard,
  getParallelTasks,
  isParallelCardDismissed,
  openParallel,
  parallelSnapshot,
  subscribeParallel,
} from '../agent/parallel-store'
import type { ParallelTask } from '../agent/parallel-types'
import { useDesktop } from '../store'

const STATUS_LABEL: Record<ParallelTask['status'], string> = {
  starting: '启动中',
  running: '运行中',
  waiting_lock: '等待构建锁',
  awaiting_hitl: '等待确认',
  done: '已完成',
  failed: '失败',
  interrupted: '已中断',
}

export function ParallelCards() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  // Inline cards are only for settled children; running ones live in the rail.
  // Closing one hides the card only: the child stays in the rail and the drawer.
  const merged = getParallelTasks(session.id).filter(
    (task) => task.mergedAt && !isParallelCardDismissed(task.id),
  )
  if (merged.length === 0) return null
  return (
    <div className="parallel-inline">
      {merged.map((task) => (
        <div key={task.id} className="parallel-inline-card" data-status={task.status}>
          <button
            type="button"
            className="parallel-inline-main"
            onClick={() => openParallel(task.id)}
          >
            <span className="parallel-inline-head">
              <span className="parallel-inline-mark" aria-hidden>
                ∥
              </span>
              <span className="parallel-inline-title">{task.title}</span>
              <span className="parallel-inline-status">{STATUS_LABEL[task.status]}</span>
            </span>
            {task.summary ? <span className="parallel-inline-summary">{task.summary}</span> : null}
            {task.files.length > 0 ? (
              <span className="parallel-inline-files">
                {task.files.slice(0, 6).map((file) => (
                  <span key={file.path} className="parallel-inline-file">
                    {file.path}
                  </span>
                ))}
                {task.files.length > 6 ? (
                  <span className="parallel-inline-file">+{task.files.length - 6}</span>
                ) : null}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            className="parallel-inline-close"
            title="关闭"
            aria-label={`关闭「${task.title}」`}
            onClick={() => dismissParallelCard(task.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
