/**
 * The report pane: blocks the model keeps beside the chat.
 *
 * One block per process / run / result. A block is written by the host's
 * built-in `ui::report` tool; this component never asks the model for anything
 * and never parses the transcript. With no blocks it renders nothing, so a
 * conversation that never reported looks exactly as it did.
 *
 * COLLAPSE RULE
 *
 * Up to three blocks fit open. Past that the pane keeps only the newest block
 * open and folds the rest to their headers — a long session accumulates blocks,
 * and ten expanded summaries would bury the live one. The user can still open
 * or close any block; that choice sticks for that block until it is removed.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  defaultExpandedIds,
  getReportsVersion,
  sessionReports,
  subscribeReports,
} from '../agent/report-store'
import type { TuiReport, TuiReportStatus, TuiReportStepState } from '../agent/tui-types'
import { useDesktop } from '../store'
import { MarkdownBody } from './MarkdownBody'

const STATUS_LABEL: Record<TuiReportStatus, string> = {
  running: '运行中',
  done: '完成',
  failed: '失败',
  partial: '部分完成',
  cancelled: '已取消',
}

const STEP_GLYPH: Record<TuiReportStepState, string> = {
  pending: '○',
  running: '●',
  done: '✓',
  failed: '✕',
  skipped: '–',
}

function elapsed(ms: number): string {
  if (ms < 1_000) return '刚刚'
  if (ms < 60_000) return `${Math.floor(ms / 1_000)} 秒前`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时前`
  return new Date(Date.now() - ms).toLocaleDateString()
}

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes}m${String(total % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`
}

export function ReportPane() {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeReports, getReportsVersion, getReportsVersion)
  const reports = sessionReports(session.id)
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [now, setNow] = useState(() => Date.now())
  const ids = useMemo(() => reports.map((report) => report.id).join('|'), [reports])
  const running = reports.filter((report) => report.status === 'running').length

  // One ticker only while something runs: a settled pane must not re-render.
  useEffect(() => {
    if (running === 0) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [running])

  // Drop choices for blocks that no longer exist, so a reused id starts fresh.
  useEffect(() => {
    const alive = new Set(ids ? ids.split('|') : [])
    setOverrides((prev) => {
      const kept = Object.fromEntries(Object.entries(prev).filter(([id]) => alive.has(id)))
      return Object.keys(kept).length === Object.keys(prev).length ? prev : kept
    })
  }, [ids])

  if (reports.length === 0) return null

  const defaults = new Set(defaultExpandedIds(reports))
  const isOpen = (id: string): boolean => overrides[id] ?? defaults.has(id)

  return (
    <aside className="report-pane" aria-label="汇报">
      <header className="report-pane-head">
        <strong>汇报</strong>
        <span className="report-pane-meta">
          {running > 0 ? `${running} 运行中` : `${reports.length} 块`}
        </span>
      </header>
      <div className="report-pane-list">
        {reports.map((report) => (
          <ReportBlock
            key={report.id}
            report={report}
            open={isOpen(report.id)}
            now={now}
            onToggle={() => setOverrides((prev) => ({ ...prev, [report.id]: !isOpen(report.id) }))}
          />
        ))}
      </div>
    </aside>
  )
}

function ReportBlock({
  report,
  open,
  now,
  onToggle,
}: {
  report: TuiReport
  open: boolean
  now: number
  onToggle: () => void
}) {
  const steps = report.steps ?? []
  const done = steps.filter((step) => step.state === 'done' || step.state === 'skipped').length
  const pct = steps.length > 0 ? Math.round((done / steps.length) * 100) : 0
  const summary = report.summary?.trim() ?? ''
  const hasBody =
    Boolean(report.note) ||
    steps.length > 0 ||
    Boolean(summary) ||
    (report.facts?.length ?? 0) > 0 ||
    (report.artifacts?.length ?? 0) > 0
  const headline = report.note ?? summary.split('\n')[0]?.slice(0, 90) ?? ''

  return (
    <section className="report-block" data-status={report.status} data-open={open ? '1' : '0'}>
      <button
        type="button"
        className="report-block-head"
        onClick={onToggle}
        aria-expanded={open}
        title={open ? '收起这块汇报' : '展开这块汇报'}
      >
        <i className="report-dot" aria-hidden="true" />
        <span className="report-title">{report.title}</span>
        {steps.length > 0 ? (
          <span className="report-count">
            {done}/{steps.length}
          </span>
        ) : null}
        <span className="report-chevron" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
      </button>

      {!open ? (
        <div className="report-block-peek">
          <span className="report-status">{STATUS_LABEL[report.status]}</span>
          {headline ? <span className="report-peek-text">{headline}</span> : null}
          <span className="report-age">{elapsed(now - report.updatedAt)}</span>
        </div>
      ) : (
        <div className="report-block-body">
          <div className="report-block-line">
            <span className="report-status">{STATUS_LABEL[report.status]}</span>
            <span className="report-age">
              {report.status === 'running'
                ? `运行 ${duration(now - report.createdAt)}`
                : elapsed(now - report.updatedAt)}
            </span>
          </div>

          {report.note ? <p className="report-note">{report.note}</p> : null}

          {steps.length > 0 ? (
            <>
              <div className="report-progress" aria-hidden="true">
                <i style={{ width: `${pct}%` }} />
              </div>
              <ol className="report-steps">
                {steps.map((step) => (
                  <li key={step.key} className="report-step" data-state={step.state}>
                    <span className="report-step-glyph" aria-hidden="true">
                      {STEP_GLYPH[step.state]}
                    </span>
                    <span className="report-step-text">
                      <span className="report-step-label">{step.label}</span>
                      {step.detail ? (
                        <span className="report-step-detail">{step.detail}</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          ) : null}

          {(report.facts?.length ?? 0) > 0 ? (
            <div className="report-facts">
              {report.facts?.map((fact) => (
                <div
                  key={`${fact.label}:${fact.value}`}
                  className="report-fact"
                  data-tone={fact.tone}
                >
                  <span className="report-fact-value">{fact.value}</span>
                  <span className="report-fact-label">{fact.label}</span>
                </div>
              ))}
            </div>
          ) : null}

          {summary ? (
            <div className="report-summary">
              <MarkdownBody text={summary} />
            </div>
          ) : null}

          {(report.artifacts?.length ?? 0) > 0 ? (
            <div className="report-artifacts">
              <span className="report-section-label">产物</span>
              {report.artifacts?.map((artifact) => (
                <div
                  key={`${artifact.label}:${artifact.path ?? artifact.url ?? ''}`}
                  className="report-artifact"
                  title={artifact.note ?? artifact.path ?? artifact.url ?? artifact.label}
                >
                  <span className="report-artifact-label">{artifact.label}</span>
                  {(artifact.path ?? artifact.url) ? (
                    <code className="report-artifact-path">{artifact.path ?? artifact.url}</code>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {!hasBody ? <p className="report-empty">还没有内容</p> : null}
        </div>
      )}
    </section>
  )
}
