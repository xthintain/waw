import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiCancelWorkflowRun,
  tuiFetchWorkflowRuns,
  tuiFetchWorkflowTemplates,
  tuiQueue,
  tuiStartWorkflowRun,
} from '../agent/tui-bridge'
import type { TuiWorkflowRun, TuiWorkflowRunStatus, TuiWorkflowTemplate } from '../agent/tui-types'
import {
  getWorkflowRunsVersion,
  isTerminalWorkflowStatus,
  subscribeWorkflowRuns,
  workflowRunStatus,
} from '../agent/workflow-run-store'
import { sessionOwnsRun, useDesktop } from '../store'

const STATUS_LABEL: Record<TuiWorkflowRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const DEPTHS = [
  { id: 'deep', templateId: 'explore', label: '深入', hint: '定位 → 追踪 → 综合' },
  { id: 'quick', templateId: 'explore-quick', label: '快速', hint: '定位 → 综合' },
] as const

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

/**
 * 「任务」：把工作流 Run 当成可排队的后台任务来用。
 *
 * 与 Settings → 工作流 的区别不是外观，而是用途：这里是探索任务的入口
 * （`explore` / `explore-quick`），启动时可以把主题填进模板的 InputText，
 * 并选择「完成后唤醒模型」——宿主的 `notify: 'wake'` 会在会话忙时排队、
 * 空闲时直接起一轮，取消则从不打扰。
 */
export function TasksPanel() {
  const { state, session, dispatch, send } = useDesktop()
  const [templates, setTemplates] = useState<TuiWorkflowTemplate[] | null>(null)
  const [runs, setRuns] = useState<TuiWorkflowRun[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [topic, setTopic] = useState(state.dialogTopic ?? '')
  const [depth, setDepth] = useState<(typeof DEPTHS)[number]['id']>('deep')
  const [notify, setNotify] = useState(true)
  const [openOutput, setOpenOutput] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const runsVersion = useSyncExternalStore(subscribeWorkflowRuns, getWorkflowRunsVersion)
  const running = sessionOwnsRun(state, session.id)

  useEffect(() => {
    if (state.dialogTopic) setTopic(state.dialogTopic)
  }, [state.dialogTopic])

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

  const start = async (input?: { templateId?: string; label?: string }) => {
    const target = input?.templateId ?? DEPTHS.find((d) => d.id === depth)!.templateId
    const label = (input?.label ?? topic).trim()
    if (!label) {
      setError('请先填写探索主题')
      return
    }
    setBusy('start')
    setError('')
    setNote('')
    try {
      const result = await tuiStartWorkflowRun({
        templateId: target,
        sessionId: session.id,
        label,
        fills: { '1.text': label },
        resources: { notify: notify ? 'wake' : 'none' },
      })
      if (!result.ok) {
        setError(`启动失败：${result.message ?? '未知错误'}`)
        return
      }
      setNote(
        notify
          ? '已提交。完成后的报告会唤醒当前会话（若正在运行则排队）。'
          : '已提交。完成后不会自动唤醒；可在任务卡片上手动发给模型。',
      )
      await refresh()
    } finally {
      setBusy(null)
    }
  }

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

  const handToModel = async (run: TuiWorkflowRun) => {
    const report = outputText(run)
    const text = [
      `[explore] 任务报告：${run.label ?? templateName(run.templateId)}`,
      report || run.error || '（无输出）',
      '请基于以上结论继续；不确定的地方用 code::map / rg 核实到 file:line。',
    ].join('\n')
    if (running) {
      const queued = await tuiQueue(text, session.id)
      setNote(queued ? '当前对话在运行，报告已排队，本轮结束后处理。' : '排队失败：host 未接受。')
      return
    }
    send(text)
    dispatch({ type: 'dialog', dialog: null })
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
        <div>
          <h2 id="desk-dialog-title">任务</h2>
          <p className="tasks-note">
            把探索当成后台任务：运行完可自动唤醒模型；会话忙时排队，不会覆盖当前对话。
          </p>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>

      <div className="tasks-form">
        <label className="tasks-field tasks-field-grow">
          <span>探索主题</span>
          <input
            value={topic}
            placeholder="例如：会话 memory 三级写入链路"
            onChange={(event) => setTopic(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void start()
            }}
          />
        </label>
        <div className="tasks-field">
          <span>深度</span>
          <div className="tasks-segmented" role="group" aria-label="探索深度">
            {DEPTHS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={depth === item.id ? 'on' : undefined}
                title={item.hint}
                onClick={() => setDepth(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <label className="tasks-check">
          <input
            type="checkbox"
            checked={notify}
            onChange={(event) => setNotify(event.target.checked)}
          />
          完成后唤醒模型
        </label>
        <button
          type="button"
          className="btn solid"
          disabled={busy === 'start'}
          onClick={() => void start()}
        >
          {busy === 'start' ? '提交中…' : '开始探索'}
        </button>
      </div>

      {error ? <p className="tasks-error">{error}</p> : null}
      {note ? <p className="tasks-info">{note}</p> : null}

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
              onStop={() => void stop(run)}
              onOpen={() => undefined}
              open={false}
            />
          ))}
        </div>
      )}

      <h3 className="tasks-subhead">已完成</h3>
      {finished.length === 0 ? (
        <p className="tasks-empty">
          本进程还没有完成的任务。Run 存在 host 内存里，重启 host 会清空。
        </p>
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
              onHand={() => void handToModel(run)}
              onRerun={() => void start({ templateId: run.templateId, label: run.label })}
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
  onHand,
  onRerun,
}: {
  run: TuiWorkflowRun
  name: string
  busy: string | null
  open: boolean
  onOpen: () => void
  onStop: () => void
  onHand?: () => void
  onRerun?: () => void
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
        <div className="task-progress" aria-label={`节点 ${progress.done}/${progress.total}`}>
          <span className="task-bar">
            <span
              style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
            />
          </span>
          <i>
            {progress.done}/{progress.total}
          </i>
        </div>
      ) : null}
      {run.error ? <p className="task-error">{run.error}</p> : null}
      {run.wakeError ? (
        <p className="task-note">唤醒未送达：{run.wakeError}</p>
      ) : run.notified ? (
        <p className="task-note">报告已交给会话{status === 'completed' ? '（忙时排队）' : ''}</p>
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
          <>
            <button type="button" className="btn ghost" onClick={onOpen}>
              {open ? '收起报告' : '看报告'}
            </button>
            {onHand ? (
              <button type="button" className="btn ghost" onClick={onHand}>
                发给模型
              </button>
            ) : null}
            {onRerun ? (
              <button type="button" className="btn ghost" onClick={onRerun}>
                再跑一次
              </button>
            ) : null}
          </>
        )}
      </div>
    </article>
  )
}
