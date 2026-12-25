/**
 * Level 2 Fullscreen Tasks Console (`activeWorkshop === 'tasks'`).
 *
 * Unifies workflow runs (`TasksPanel`), scheduled jobs (`ScheduledTasks`),
 * session reports (`report-store`), and detached shell jobs (`tuiFetchTaskOutput`
 * / `tuiKillTask`) into one clear panoramic console.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  closeWorkshop,
  getHolographicUi,
  getHolographicUiVersion,
  subscribeHolographicUi,
} from '../../agent/holographic-ui-store'
import { getReportsVersion, sessionReports, subscribeReports } from '../../agent/report-store'
import {
  allTasks,
  applyTaskUpdate,
  getTasksVersion,
  markTasksSeen,
  sessionTasks,
  subscribeTasks,
} from '../../agent/task-store'
import { tuiFetchTaskOutput, tuiKillTask } from '../../agent/tui-host-api'
import type { TuiTaskOutput, TuiTaskSummary } from '../../agent/tui-types'
import { Icon } from '../../components/ui/Icon'
import { Tip } from '../../components/ui/Tip'
import {
  commandLine,
  formatTaskAge,
  TASK_STATUS_LABEL,
  taskElapsed,
  taskTone,
} from '../../lib/task-format'
import { MarkdownBody } from '../../main/MarkdownBody'
import { ScheduledTasks } from '../../main/ScheduledTasks'
import { TasksPanel } from '../../main/TasksPanel'
import { useDesktop } from '../../store'

type ConsoleTab = 'all' | 'workflows' | 'schedules' | 'shell' | 'reports'
const LOG_BYTES = 262_144

export function TasksCenter() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeHolographicUi, getHolographicUiVersion, getHolographicUiVersion)
  useSyncExternalStore(subscribeReports, getReportsVersion, getReportsVersion)
  useSyncExternalStore(subscribeTasks, getTasksVersion, getTasksVersion)

  const open = getHolographicUi().activeWorkshop === 'tasks'
  const [tab, setTab] = useState<ConsoleTab>('all')
  const [shellScope, setShellScope] = useState<'session' | 'all'>('session')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [output, setOutput] = useState<TuiTaskOutput | null>(null)
  const [outputLoading, setOutputLoading] = useState(false)
  const [killError, setKillError] = useState('')

  const reports = sessionReports(session.id)
  const shellRows = shellScope === 'session' ? sessionTasks(session.id) : allTasks()
  const selectedTask = shellRows.find((row) => row.id === selectedTaskId) ?? shellRows[0] ?? null
  const activeTaskId = selectedTask?.id ?? ''
  const activeTaskKey = selectedTask
    ? `${selectedTask.status}:${selectedTask.bytesOut}:${selectedTask.bytesErr}`
    : ''

  useEffect(() => {
    if (!open) return
    markTasksSeen(session.id)
  }, [open, session.id])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      closeWorkshop()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  useEffect(() => {
    if (!open || !activeTaskId) {
      setOutput(null)
      return
    }
    let alive = true
    const load = async () => {
      if (alive) setOutputLoading(true)
      const next = await tuiFetchTaskOutput(activeTaskId, LOG_BYTES)
      if (!alive) return
      setOutputLoading(false)
      setOutput(next)
    }
    void load()
    const running = shellRows.find((task) => task.id === activeTaskId)?.status === 'running'
    const timer = running ? window.setInterval(() => void load(), 2_000) : null
    return () => {
      alive = false
      if (timer !== null) window.clearInterval(timer)
    }
  }, [open, activeTaskId, activeTaskKey])

  if (!open) return null

  const stopShellTask = async (task: TuiTaskSummary) => {
    setKillError('')
    const result = await tuiKillTask(task.id)
    if (result.task) applyTaskUpdate(result.task)
    if (!result.ok) setKillError(result.message ?? '无法终止任务')
  }

  return (
    <div className="tasks-center" role="dialog" aria-modal="true" aria-label="任务控制台">
      <header className="tasks-center-head">
        <div className="tasks-center-title">
          <Icon name="tasks" size={15} />
          <h2>任务控制台</h2>
          <span className="tasks-center-sub">{session.title}</span>
        </div>
        <div className="tasks-center-tabs" role="tablist" aria-label="任务分类">
          {(
            [
              ['all', '全景'],
              ['workflows', '工作流'],
              ['schedules', '定时'],
              ['shell', `后台命令 (${shellRows.length})`],
              ['reports', `汇报 (${reports.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'tasks-center-tab on' : 'tasks-center-tab'}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <Tip label="关闭 · Esc">
          <button
            type="button"
            className="tasks-icon-btn"
            aria-label="关闭任务控制台"
            onClick={() => closeWorkshop()}
          >
            <Icon name="close" size={14} />
          </button>
        </Tip>
      </header>

      <div className={`tasks-center-body layout-${tab}`}>
        {tab === 'all' || tab === 'workflows' ? (
          <section className="tasks-center-card" aria-label="工作流任务">
            <TasksPanel />
          </section>
        ) : null}

        {tab === 'all' || tab === 'schedules' ? (
          <section className="tasks-center-card" aria-label="定时任务">
            <ScheduledTasks />
          </section>
        ) : null}

        {tab === 'all' || tab === 'shell' ? (
          <section className="tasks-center-card tasks-center-shell" aria-label="后台命令任务">
            <div className="tasks-center-card-head">
              <h3>后台命令</h3>
              <div className="tasks-scope-group" role="group" aria-label="命令范围">
                <button
                  type="button"
                  className={shellScope === 'session' ? 'on' : undefined}
                  aria-pressed={shellScope === 'session'}
                  onClick={() => setShellScope('session')}
                >
                  本会话
                </button>
                <button
                  type="button"
                  className={shellScope === 'all' ? 'on' : undefined}
                  aria-pressed={shellScope === 'all'}
                  onClick={() => setShellScope('all')}
                >
                  全部
                </button>
              </div>
            </div>
            {killError ? <p className="tasks-error">{killError}</p> : null}
            <div className="tasks-shell-split">
              <ul className="tasks-shell-list" aria-label="后台任务列表">
                {shellRows.length === 0 ? (
                  <li className="tasks-empty">没有后台命令任务。</li>
                ) : (
                  shellRows.map((task) => (
                    <li key={task.id}>
                      <button
                        type="button"
                        className="tasks-shell-row"
                        data-tone={taskTone(task.status)}
                        aria-current={task.id === activeTaskId ? 'true' : undefined}
                        onClick={() => setSelectedTaskId(task.id)}
                      >
                        <code>{commandLine(task.command, 48)}</code>
                        <span className="tasks-shell-meta">
                          {TASK_STATUS_LABEL[task.status]} · {formatTaskAge(taskElapsed(task))}
                        </span>
                      </button>
                    </li>
                  ))
                )}
              </ul>
              <div className="tasks-shell-log">
                {selectedTask ? (
                  <>
                    <div className="tasks-shell-log-head">
                      <code title={selectedTask.command}>
                        {commandLine(selectedTask.command, 60)}
                      </code>
                      {selectedTask.status === 'running' ? (
                        <button
                          type="button"
                          className="btn ghost"
                          onClick={() => void stopShellTask(selectedTask)}
                        >
                          停止
                        </button>
                      ) : null}
                      {outputLoading ? <span className="tasks-shell-meta">读取中…</span> : null}
                    </div>
                    <pre className="tasks-shell-output">
                      {output
                        ? [output.stdout, output.stderr].filter(Boolean).join('') || '（暂无输出）'
                        : '（暂无输出）'}
                    </pre>
                  </>
                ) : (
                  <p className="tasks-empty">选中一条命令查看输出。</p>
                )}
              </div>
            </div>
          </section>
        ) : null}

        {tab === 'all' || tab === 'reports' ? (
          <section className="tasks-center-card" aria-label="会话汇报">
            <div className="tasks-center-card-head">
              <h3>汇报</h3>
              <span className="tasks-shell-meta">{reports.length} 条</span>
            </div>
            {reports.length === 0 ? (
              <p className="tasks-empty">暂无汇报记录。</p>
            ) : (
              <div className="tasks-reports-list">
                {reports.map((report) => (
                  <article key={report.id} className="tasks-report-card">
                    <header className="tasks-report-head">
                      <strong>{report.title}</strong>
                      <span className="tasks-shell-meta">{report.status}</span>
                    </header>
                    {report.note ? <p className="tasks-report-note">{report.note}</p> : null}
                    {report.summary ? (
                      <div className="tasks-report-summary">
                        <MarkdownBody text={report.summary} />
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  )
}
