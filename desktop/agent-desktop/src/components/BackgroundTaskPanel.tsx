import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  applyTaskUpdate,
  allTasks,
  getTasksVersion,
  markTasksSeen,
  sessionTasks,
  subscribeTasks,
} from '../agent/task-store'
import {
  closeTaskPanel,
  getTaskPanelVersion,
  selectTask,
  setTaskPanelScope,
  subscribeTaskPanel,
  taskPanelOpen,
  taskPanelScope,
  taskPanelSelected,
} from '../agent/task-panel-store'
import { tuiFetchTaskOutput, tuiKillTask } from '../agent/tui-host-api'
import type { TuiTaskOutput, TuiTaskSummary } from '../agent/tui-types'
import {
  commandLine,
  formatTaskAge,
  TASK_STATUS_LABEL,
  taskElapsed,
  taskTone,
  wakeNote,
} from '../lib/task-format'
import { useStickToBottom } from '../lib/use-stick-to-bottom'
import { PANEL_EDGES } from '../settings/panel-geometry'
import { useDesktop } from '../store'
import { UiSlot } from '../plugin/UiSlot'
import { usePanelRect } from './settings/usePanelRect'

const TASK_PANEL_RECT_KEY = 'waw:desktop:background-bgt-panel-rect'
const LOG_BYTES = 262_144

/**
 * 「后台任务」：被前台预算摘到后台的 shell 作业。
 *
 * Distinct from `main/TasksPanel.tsx` (workflow explore runs): this one lists
 * detached shell jobs only, and every row is a host record rather than a
 * re-derivation. The log pane reads `GET /tasks/output` — the same bytes the
 * model would get — so "what the task printed" has one answer for both.
 */
export function BackgroundTaskPanel() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeTaskPanel, getTaskPanelVersion, getTaskPanelVersion)
  useSyncExternalStore(subscribeTasks, getTasksVersion, getTasksVersion)
  const { rect, dragging, resizing, beginMove, beginResize, reset } = usePanelRect({
    storageKey: TASK_PANEL_RECT_KEY,
    size: { width: 820, height: 560 },
  })
  const [output, setOutput] = useState<TuiTaskOutput | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const open = taskPanelOpen()
  const scope = taskPanelScope()

  const rows = scope === 'session' ? sessionTasks(session.id) : allTasks()
  const picked = taskPanelSelected()
  const selected = rows.find((task) => task.id === picked) ?? rows[0] ?? null
  const selectedId = selected?.id ?? ''
  const selectedKey = selected ? `${selected.status}:${selected.bytesOut}:${selected.bytesErr}` : ''
  const state = selected ? TASK_STATUS_LABEL[selected.status] : ''
  const tick = useStickToBottom([output?.stdout, output?.stderr], selectedId)

  // Opening the panel is the user reading the list: retire the strip's "new"
  // highlight for this conversation.
  useEffect(() => {
    if (open) markTasksSeen(session.id)
  }, [open, session.id])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeTaskPanel()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Follow the log: refetch on every row change (the host pushes one per state
  // change) and poll while the task still runs, because a quiet long build may
  // produce no state change for minutes yet the user wants the tail.
  useEffect(() => {
    if (!open || !selectedId) {
      setOutput(null)
      return
    }
    let alive = true
    const load = async () => {
      if (alive) setLoading(true)
      const next = await tuiFetchTaskOutput(selectedId, LOG_BYTES)
      if (!alive) return
      setLoading(false)
      setOutput(next)
    }
    void load()
    const running = rows.find((task) => task.id === selectedId)?.status === 'running'
    const timer = running ? setInterval(() => void load(), 2_000) : null
    return () => {
      alive = false
      if (timer) clearInterval(timer)
    }
  }, [open, selectedId, selectedKey])

  if (!open) return null

  const stop = async (task: TuiTaskSummary) => {
    setError('')
    const result = await tuiKillTask(task.id)
    if (result.task) applyTaskUpdate(result.task)
    if (!result.ok) setError(result.message ?? '无法终止任务')
  }

  const cardClass = ['bgt-panel', dragging ? 'dragging' : '', resizing ? 'resizing' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <UiSlot id="background-tasks">
      <div
        className="modal-back bgt-panel-back"
        role="presentation"
        onMouseDown={() => closeTaskPanel()}
      >
        <div
          className={cardClass}
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
          role="dialog"
          aria-modal="true"
          aria-label="后台任务"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header
            className="bgt-panel-head"
            title="拖动移动 · 双击复位"
            onPointerDown={beginMove}
            onDoubleClick={reset}
          >
            <span className="bgt-panel-title">后台任务</span>
            <div className="bgt-panel-scope" role="group" aria-label="任务范围" data-no-drag>
              <button
                type="button"
                aria-pressed={scope === 'session'}
                className={scope === 'session' ? 'on' : undefined}
                onClick={() => setTaskPanelScope('session')}
              >
                本会话
              </button>
              <button
                type="button"
                aria-pressed={scope === 'all'}
                className={scope === 'all' ? 'on' : undefined}
                onClick={() => setTaskPanelScope('all')}
              >
                全部
              </button>
            </div>
            <button
              type="button"
              className="bgt-panel-close"
              aria-label="关闭"
              onClick={() => closeTaskPanel()}
            >
              ×
            </button>
          </header>

          <div className="bgt-panel-body">
            <ul className="bgt-list" aria-label="任务列表">
              {rows.length === 0 ? (
                <li className="bgt-list-empty">
                  还没有后台任务。工具调用超过前台预算后会自动转到这里继续运行。
                </li>
              ) : null}
              {rows.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className="bgt-row"
                    data-tone={taskTone(task.status)}
                    aria-current={task.id === selectedId ? 'true' : undefined}
                    onClick={() => selectTask(task.id)}
                  >
                    <span
                      className="bgt-dot"
                      data-tone={taskTone(task.status)}
                      aria-hidden="true"
                    />
                    <span className="bgt-row-main">
                      <code>{commandLine(task.command, 56)}</code>
                      <span className="bgt-row-meta">
                        {TASK_STATUS_LABEL[task.status]}
                        {task.exitCode != null ? ` · ${task.exitCode}` : ''} ·{' '}
                        {formatTaskAge(taskElapsed(task))}
                        {task.sessionId && task.sessionId !== session.id && scope === 'all'
                          ? ' · 其它会话'
                          : ''}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>

            <section className="bgt-log" aria-label="任务输出">
              {selected ? (
                <>
                  <div className="bgt-log-head">
                    <span className="bgt-log-state" data-tone={taskTone(selected.status)}>
                      {state}
                    </span>
                    <code className="bgt-log-command" title={selected.command}>
                      {commandLine(selected.command, 64)}
                    </code>
                    {selected.status === 'running' ? (
                      <button
                        type="button"
                        className="bgt-kill"
                        onClick={() => void stop(selected)}
                      >
                        停止
                      </button>
                    ) : null}
                  </div>
                  <div className="bgt-log-meta">
                    <span title={selected.cwd}>{selected.cwd}</span>
                    {selected.pid ? <span>pid {selected.pid}</span> : null}
                    {selected.detachedAt ? <span>已转后台</span> : null}
                    {wakeNote(selected) ? <span>{wakeNote(selected)}</span> : null}
                    {loading ? <span className="bgt-log-loading">读取中…</span> : null}
                  </div>
                  {error ? <p className="form-error bgt-log-error">{error}</p> : null}
                  <div className="bgt-log-body" ref={tick.listRef} onScroll={tick.onScroll}>
                    {output
                      ? [output.stdout, output.stderr].filter(Boolean).join('') || '（暂无输出）'
                      : '（暂无输出）'}
                  </div>
                  {output?.truncated ? (
                    <p className="bgt-log-note">
                      只显示日志尾部（共 {output.bytesOut + output.bytesErr} 字节）。
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="bgt-log-empty">选择左侧任务查看输出。</p>
              )}
            </section>
          </div>

          {PANEL_EDGES.map((edge) => (
            <span
              key={edge}
              className={`settings-resize ${edge}`}
              role="separator"
              aria-label={`调整任务面板大小（${edge}）`}
              onPointerDown={(event) => beginResize(edge, event)}
            />
          ))}
        </div>
      </div>
    </UiSlot>
  )
}
