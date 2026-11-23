import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import {
  isTuiHostConnected,
  probeTuiHost,
  tuiCancelWorkflowRun,
  tuiFetchWorkflowRuns,
  tuiFetchWorkflowTemplates,
  tuiStartWorkflowRun,
} from '../../agent/tui-host-api'
import type {
  TuiWorkflowRun,
  TuiWorkflowRunStatus,
  TuiWorkflowTemplate,
} from '../../agent/tui-types'
import {
  getWorkflowRunsVersion,
  isTerminalWorkflowStatus,
  subscribeWorkflowRuns,
  workflowRunStatus,
} from '../../agent/workflow-run-store'
import { useDesktop } from '../../store'

const STATUS_LABEL: Record<TuiWorkflowRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

function nodeCount(template: TuiWorkflowTemplate): number {
  return Object.keys(template.prompt ?? {}).length
}

function clock(value: string): string {
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString() : value
}

/**
 * Settings → 工作流: the templates the module stored and the runs it is holding.
 *
 * WHY THERE IS NO GRAPH EDITOR HERE
 *
 * Templates are written by the model's `workflow::*` tools (or by hand — they are
 * JSON files under the config dir). The web agent's Canvas is a separate surface
 * with its own node semantics; until that is ported, this panel's job is the same
 * as the web run list: start a stored template, watch it, stop it.
 *
 * RUNS ARE IN MEMORY
 *
 * The host keeps run summaries in its process (see `plugins/workflow/runs.ts`), so
 * a host restart legitimately empties this list. The panel says that instead of
 * looking broken, and `workflow_run_updated` events keep statuses current while a
 * run is live. Progress/outputs have no event, hence the 2 s poll only while
 * something is non-terminal.
 */
export function WorkflowsPanel() {
  const { session } = useDesktop()
  const [templates, setTemplates] = useState<TuiWorkflowTemplate[] | null>(null)
  const [runs, setRuns] = useState<TuiWorkflowRun[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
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
      tuiFetchWorkflowRuns(),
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
  }, [])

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

  const start = async (template: TuiWorkflowTemplate) => {
    setBusy(`start:${template.id}`)
    setError('')
    try {
      const result = await tuiStartWorkflowRun({
        templateId: template.id,
        sessionId: session.id,
      })
      if (!result.ok) setError(`启动失败：${result.message ?? '未知错误'}`)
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

  const templateName = (id?: string): string =>
    (id && templates?.find((t) => t.id === id)?.name) || id || '临时图'

  return (
    <section className="settings-section workflows-panel">
      <header className="settings-section-head">
        <div className="settings-section-copy">
          <h3>工作流</h3>
        </div>
        <button type="button" className="btn ghost" onClick={() => void refresh()}>
          刷新
        </button>
      </header>

      {error ? <p className="settings-error">{error}</p> : null}

      <h4 className="settings-subhead">模板</h4>
      {templates === null ? (
        <p className="settings-row-note">正在读取模板…</p>
      ) : templates.length === 0 ? (
        <p className="settings-row-note">没有已保存的模板。</p>
      ) : (
        <div className="workflow-list">
          {templates.map((template) => (
            <div key={template.id} className="settings-row workflow-row">
              <div className="settings-row-copy">
                <span className="settings-row-label">
                  {template.name}
                  <i className="chip">{nodeCount(template)} 节点</i>
                  {template.trigger ? <i className="chip">设计树触发</i> : null}
                </span>
                <span className="settings-row-note">
                  {template.description || '无描述'} · {template.id}
                </span>
              </div>
              <div className="settings-row-control">
                <button
                  type="button"
                  className="btn ghost"
                  disabled={busy === `start:${template.id}` || Boolean(template.trigger)}
                  title={
                    template.trigger === 'design-tree'
                      ? '由设计树右侧副栏的「并行实现」启动'
                      : undefined
                  }
                  onClick={() => void start(template)}
                >
                  {busy === `start:${template.id}` ? '启动中…' : '运行'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <h4 className="settings-subhead">运行记录</h4>
      {runs === null ? (
        <p className="settings-row-note">正在读取运行记录…</p>
      ) : runs.length === 0 ? (
        <p className="settings-row-note">暂无运行。</p>
      ) : (
        <div className="workflow-list">
          {runs.map((run) => {
            const status = workflowRunStatus(run.id) ?? run.status
            const canStop = !isTerminalWorkflowStatus(status)
            return (
              <div key={run.id} className="settings-row workflow-row" data-status={status}>
                <div className="settings-row-copy">
                  <span className="settings-row-label">
                    <i className={canStop ? 'dot on' : 'dot'} />
                    {templateName(run.templateId)}
                    <i className="chip">{STATUS_LABEL[status]}</i>
                  </span>
                  <span className="settings-row-note">
                    {run.id} · {clock(run.createdAt)}
                    {run.progress ? ` · 进度 ${run.progress.done}/${run.progress.total}` : ''}
                    {run.currentNodeId ? ` · 当前节点 ${run.currentNodeId}` : ''}
                    {run.sessionId !== session.id ? ` · 会话 ${run.sessionId}` : ''}
                  </span>
                  {run.error ? <span className="settings-error">{run.error}</span> : null}
                </div>
                <div className="settings-row-control">
                  {canStop ? (
                    <button
                      type="button"
                      className="btn ghost"
                      disabled={busy === `stop:${run.id}`}
                      onClick={() => void stop(run)}
                    >
                      {busy === `stop:${run.id}` ? '取消中…' : '取消'}
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
