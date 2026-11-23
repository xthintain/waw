import { useCallback, useEffect, useState, useSyncExternalStore, type CSSProperties } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiCancelWorkflowRun,
  tuiFetchWorkflowRuns,
  tuiFetchWorkflowTemplates,
} from '../agent/tui-host-api'
import type {
  TuiWorkflowNodeProgress,
  TuiWorkflowRun,
  TuiWorkflowTemplate,
} from '../agent/tui-types'
import { WORKFLOW_STATUS_LABEL as STATUS_LABEL } from '../lib/workflow-format'
import {
  getWorkflowRunsVersion,
  isTerminalWorkflowStatus,
  subscribeWorkflowRuns,
  workflowRunStatus,
} from '../agent/workflow-run-store'
import { useDesktop } from '../store'

function outputText(run: TuiWorkflowRun): string {
  const outputs = run.outputs ?? {}
  const first = outputs.report ?? Object.values(outputs)[0]
  if (typeof first === 'string') return first
  if (first == null) return ''
  try {
    return JSON.stringify(first, null, 2)
  } catch {
    return String(first)
  }
}

function clock(value: string | undefined): string {
  if (!value) return ''
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString() : value
}

const SUB_GLYPH: Record<TuiWorkflowNodeProgress['status'], string> = {
  pending: '○',
  running: '●',
  completed: '✓',
  failed: '✕',
  skipped: '–',
}

/**
 * The rows a single graph node reported about its own work.
 *
 * `design-parallel` is one AgentDag node plus five plumbing nodes; counting the
 * outer graph would show "0/9" while seven units are being implemented. These
 * rows are what the user asked to see, so they replace the node counter.
 */
function SubProgressList({ run }: { run: TuiWorkflowRun }) {
  const rows = run.subProgress ?? []
  if (rows.length === 0 || run.progressBasis !== 'subnodes') return null
  return (
    <ul className="task-units" aria-label="单元进度">
      {rows.map((row) => (
        <li key={row.id} className="task-unit" data-status={row.status}>
          <span className="task-unit-glyph" aria-hidden="true">
            {SUB_GLYPH[row.status]}
          </span>
          <span className="task-unit-label">{row.label || row.id}</span>
          {row.attempts && row.attempts > 1 ? (
            <span className="task-unit-attempts">第 {row.attempts} 次</span>
          ) : null}
          {row.error ? <span className="task-unit-error">{row.error}</span> : null}
        </li>
      ))}
    </ul>
  )
}

/**
 * 「任务」：模型在后台跑的工作流任务（`explore` / `explore-quick` 等）的只读视图
 * ——队列、状态、进度与报告。任务由模型通过 workflow 工具发起，面板不提供启动
 * 入口；只保留「取消」，用于停掉一个卡住的任务。
 */
export function TasksPanel({ onClose }: { onClose?: () => void } = {}) {
  const { session } = useDesktop()
  const [templates, setTemplates] = useState<TuiWorkflowTemplate[] | null>(null)
  const [runs, setRuns] = useState<TuiWorkflowRun[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [openOutput, setOpenOutput] = useState<string | null>(null)
  const runsVersion = useSyncExternalStore(subscribeWorkflowRuns, getWorkflowRunsVersion)

  const refresh = useCallback(async () => {
    const ok = isTuiHostConnected() || (await probeTuiHost())
    if (!ok) {
      setError('TUI host 未连接（请先启动 pnpm --filter @waw/tui host）')
      setTemplates(null)
      setRuns(null)
      return
    }
    const [nextTemplates, nextRuns] = await Promise.all([
      tuiFetchWorkflowTemplates(),
      tuiFetchWorkflowRuns(session.id),
    ])
    if (nextTemplates === null && nextRuns === null) {
      setError('工作流模块未启用，或 host 未响应 — 到「模块」打开 workflow 后重试')
      setTemplates(null)
      setRuns(null)
      return
    }
    setError('')
    setTemplates(nextTemplates ?? [])
    setRuns(nextRuns ?? [])
  }, [session.id])

  useEffect(() => {
    void refresh()
  }, [refresh, runsVersion])

  const live = (runs ?? []).some(
    (run) => !isTerminalWorkflowStatus(workflowRunStatus(run.id) ?? run.status),
  )
  useEffect(() => {
    if (!live) return
    const timer = window.setInterval(() => void refresh(), 2_000)
    return () => window.clearInterval(timer)
  }, [live, refresh])

  const templateName = (id?: string): string =>
    (id && templates?.find((t) => t.id === id)?.name) || id || '临时图'

  const stop = async (run: TuiWorkflowRun) => {
    setBusy(`stop:${run.id}`)
    setError('')
    try {
      const result = await tuiCancelWorkflowRun(run.id)
      if (!result.ok) setError(`取消失败：${result.message ?? '未知错误'}`)
      await refresh()
    } finally {
      setBusy(null)
    }
  }

  const active = (runs ?? []).filter(
    (run) => !isTerminalWorkflowStatus(workflowRunStatus(run.id) ?? run.status),
  )
  const finished = (runs ?? []).filter((run) =>
    isTerminalWorkflowStatus(workflowRunStatus(run.id) ?? run.status),
  )

  return (
    <section className="tasks-panel" data-testid="tasks-panel">
      <header className="tasks-head">
        <h2>任务</h2>
        <div className="tasks-head-actions">
          <button type="button" className="btn ghost" onClick={() => void refresh()}>
            刷新
          </button>
          {onClose ? (
            <button
              type="button"
              className="tasks-close"
              aria-label="关闭任务面板"
              title="关闭"
              onClick={onClose}
            >
              ×
            </button>
          ) : null}
        </div>
      </header>

      {error ? <p className="tasks-error">{error}</p> : null}

      <h3 className="tasks-subhead">进行中 / 排队</h3>
      {active.length === 0 ? (
        <p className="tasks-empty">没有运行中的任务。</p>
      ) : (
        <div className="task-list">
          {active.map((run) => (
            <TaskCard
              key={run.id}
              run={run}
              name={templateName(run.templateId)}
              busy={busy}
              open={false}
              onOpen={() => undefined}
              onStop={() => void stop(run)}
            />
          ))}
        </div>
      )}

      <h3 className="tasks-subhead">已完成</h3>
      {finished.length === 0 ? (
        <p className="tasks-empty">还没有完成的任务。</p>
      ) : (
        <div className="task-list">
          {finished.map((run) => (
            <TaskCard
              key={run.id}
              run={run}
              name={templateName(run.templateId)}
              busy={busy}
              open={openOutput === run.id}
              onOpen={() => setOpenOutput((id) => (id === run.id ? null : run.id))}
              onStop={() => undefined}
            />
          ))}
        </div>
      )}
    </section>
  )
}

function TaskCard({
  run,
  name,
  busy,
  open,
  onOpen,
  onStop,
}: {
  run: TuiWorkflowRun
  name: string
  busy: string | null
  open: boolean
  onOpen: () => void
  onStop: () => void
}) {
  const status = workflowRunStatus(run.id) ?? run.status
  const report = outputText(run)
  const progress = run.progress
  const terminal = isTerminalWorkflowStatus(status)
  return (
    <article className="task-card" data-status={status}>
      <div className="task-card-head">
        <span className="task-status" data-status={status}>
          {STATUS_LABEL[status]}
        </span>
        <span className="task-title">{run.label || name}</span>
        <span className="task-meta">
          {name} · {clock(run.createdAt)}
          {run.endedAt ? ` → ${clock(run.endedAt)}` : ''}
        </span>
      </div>
      {progress ? (
        <div className="task-progress-row">
          <div
            className="task-progress"
            aria-label={`${run.progressBasis === 'subnodes' ? '单元' : '节点'} ${progress.done}/${progress.total}`}
            style={
              {
                '--task-progress': `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
              } as CSSProperties
            }
          >
            <span />
          </div>
          <span className="task-progress-count">
            {progress.done}/{progress.total}
          </span>
        </div>
      ) : null}
      <SubProgressList run={run} />
      {run.error ? <p className="task-error">{run.error}</p> : null}
      {run.wakeError ? (
        <p className="task-note">唤醒未送达：{run.wakeError}</p>
      ) : run.notified ? (
        <p className="task-note">报告已交给会话</p>
      ) : null}
      {open ? <pre className="task-output">{report || '（无输出）'}</pre> : null}
      <div className="task-actions">
        {!terminal ? (
          <button
            type="button"
            className="btn ghost"
            disabled={busy === `stop:${run.id}`}
            onClick={onStop}
          >
            取消
          </button>
        ) : (
          <button type="button" className="btn ghost" onClick={onOpen}>
            {open ? '收起报告' : '看报告'}
          </button>
        )}
      </div>
    </article>
  )
}
