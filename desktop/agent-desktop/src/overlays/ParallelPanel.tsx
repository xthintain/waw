/**
 * Drawer for one parallel child's own conversation.
 *
 * The child transcript is read from its JSONL (the same `GET
 * /sessions/history` the main conversation uses) and, while it runs, from the
 * blocks the store captured live. Nothing here is merged into the main chat:
 * this is the "secondary record" the main conversation points at.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  getParallelChildBlocks,
  getParallelTask,
  getSelectedParallel,
  openParallel,
  parallelSnapshot,
  subscribeParallel,
} from '../agent/parallel-store'
import type { ParallelTask } from '../agent/parallel-types'
import {
  isTuiHostConnected,
  tuiCancelParallel,
  tuiFetchHistory,
  tuiRemoveParallel,
} from '../agent/tui-host-api'
import { messagesFromTuiBlocks } from '../agent/tui-history'
import type { ChatMessage } from '../types'

const STATUS_LABEL: Record<ParallelTask['status'], string> = {
  starting: '启动中',
  running: '运行中',
  waiting_lock: '等待构建锁',
  awaiting_hitl: '等待确认',
  done: '已完成',
  failed: '失败',
  interrupted: '已中断',
}

export function ParallelPanel() {
  useSyncExternalStore(subscribeParallel, parallelSnapshot, parallelSnapshot)
  const childId = getSelectedParallel()
  const task = getParallelTask(childId)
  const [fetched, setFetched] = useState<ChatMessage[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!childId) {
      setFetched([])
      return
    }
    let alive = true
    setLoading(true)
    void tuiFetchHistory(childId, { limit: 200 })
      .then((page) => {
        if (!alive) return
        setFetched(page ? messagesFromTuiBlocks(page.blocks) : [])
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [childId])

  useEffect(() => {
    if (!childId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Esc closes the panel first, not the run it is showing.
      event.stopPropagation()
      openParallel(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [childId])

  if (!childId || !task) return null

  const liveBlocks = getParallelChildBlocks(childId)
  const messages = liveBlocks.length > 0 ? messagesFromTuiBlocks(liveBlocks) : fetched
  const busy =
    task.status === 'running' ||
    task.status === 'starting' ||
    task.status === 'waiting_lock' ||
    task.status === 'awaiting_hitl'

  return (
    <div className="parallel-back" role="presentation" onClick={() => openParallel(null)}>
      <aside
        className="parallel-panel"
        role="dialog"
        aria-modal="true"
        aria-label={`并行会话：${task.title}`}
        data-status={task.status}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="parallel-panel-head">
          <div className="parallel-panel-name">
            <span className="parallel-panel-mark" aria-hidden>
              ∥
            </span>
            <div>
              <strong>{task.title}</strong>
              <span className="parallel-panel-sub">
                {STATUS_LABEL[task.status]}
                {task.model ? ` · ${task.model}` : ''}
                {task.activity ? ` · ${task.activity}` : ''}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="parallel-panel-close"
            aria-label="关闭"
            onClick={() => openParallel(null)}
          >
            ×
          </button>
        </header>

        {task.error ? <p className="parallel-panel-error">{task.error}</p> : null}

        {task.summary ? (
          <section className="parallel-panel-section">
            <h4>完成总结</h4>
            <p className="parallel-panel-summary">{task.summary}</p>
            {task.verification ? (
              <p className="parallel-panel-note">验证：{task.verification}</p>
            ) : null}
            {task.remaining ? (
              <p className="parallel-panel-note">未完成：{task.remaining}</p>
            ) : null}
          </section>
        ) : null}

        {task.files.length > 0 ? (
          <section className="parallel-panel-section">
            <h4>编辑的文件</h4>
            <ul className="parallel-panel-files">
              {task.files.map((file) => (
                <li key={file.path}>
                  <span className="parallel-file-path">{file.path}</span>
                  <span className="parallel-file-stat">
                    +{file.added} −{file.removed}
                  </span>
                  {file.note ? <span className="parallel-file-note">{file.note}</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {task.conflicts.length > 0 ? (
          <section className="parallel-panel-section">
            <h4>冲突</h4>
            <ul className="parallel-panel-files">
              {task.conflicts.map((conflict, index) => (
                <li key={`${conflict.target}-${index}`}>
                  <span className="parallel-file-path">{conflict.target}</span>
                  <span className="parallel-file-note">{conflict.reason}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="parallel-panel-section parallel-panel-transcript">
          <h4>子会话记录</h4>
          {loading && liveBlocks.length === 0 ? (
            <p className="parallel-panel-note">载入中…</p>
          ) : messages.length === 0 ? (
            <p className="parallel-panel-note">还没有消息。</p>
          ) : (
            messages.map((message) => (
              <div key={message.id} className={`parallel-msg ${message.role}`}>
                {message.text ? <p>{message.text}</p> : null}
                {message.tools.length > 0 ? (
                  <div className="parallel-msg-tools">
                    {message.tools.map((tool) => (
                      <span key={tool.id} className="parallel-msg-tool" data-status={tool.status}>
                        {tool.name}
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>
            ))
          )}
        </section>

        <footer className="parallel-panel-foot">
          {busy && isTuiHostConnected() ? (
            <button type="button" onClick={() => void tuiCancelParallel(task.id)}>
              停止子会话
            </button>
          ) : null}
          <button
            type="button"
            className="danger"
            onClick={() => {
              void tuiRemoveParallel(task.id).finally(() => openParallel(null))
            }}
          >
            删除记录
          </button>
        </footer>
      </aside>
    </div>
  )
}
