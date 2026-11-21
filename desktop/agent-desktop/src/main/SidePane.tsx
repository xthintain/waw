/**
 * The chat's right column: one list of everything happening beside the
 * conversation — reports, workflow runs and scheduled tasks.
 *
 * The three kinds are blocks of the same shape, ordered by when they were
 * created rather than grouped by type: a task run, the report it produced and
 * the timer waiting in the background read as one timeline.
 *
 * COLLAPSE RULE
 *
 * Live work and up to three blocks are open; the rest fold to their headers.
 * The user's own choice for a block sticks until that block disappears.
 *
 * The pane is rendered only while it is open — closing is a decision that
 * stays closed, and `side-pane-store` keeps counting what arrives meanwhile.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  getDesignTreeVersion,
  readDesignTreeFor,
  subscribeDesignTrees,
} from '../agent/design-tree-store'
import { getReportsVersion, subscribeReports } from '../agent/report-store'
import {
  getSidePaneVersion,
  isLiveItem,
  markSidePaneSeen,
  refreshSidePane,
  sidePaneError,
  sidePaneItems,
  subscribeSidePane,
  type SidePaneItem,
} from '../agent/side-pane-store'
import { isTuiHostConnected, tuiCancelWorkflowRun } from '../agent/tui-host-api'
import type {
  TuiReport,
  TuiReportStepState,
  TuiSchedulerJob,
  TuiWorkflowNodeProgress,
  TuiWorkflowRun,
} from '../agent/tui-types'
import { formatCountdown, formatScheduleAt, repeatLabel } from '../lib/schedule-format'
import {
  currentWorkflowNode,
  workflowElapsedMs,
  workflowNodeLabel,
  workflowProgress,
} from '../lib/workflow-format'
import { stageDurationMs, stageView } from '../lib/workflow-stages'
import { DEMO_DESIGN_TREE } from '../fixtures'
import { useDesktop } from '../store'
import { Icon } from '../components/ui/Icon'
import { Tip } from '../components/ui/Tip'
import { DesignTreePanel } from './DesignTreePanel'
import { MarkdownBody } from './MarkdownBody'

/** Blocks open at once when the user has not said otherwise. */
const EXPAND_LIMIT = 3

const REPORT_STATUS: Record<string, string> = {
  running: '运行中',
  done: '完成',
  failed: '失败',
  partial: '部分完成',
  cancelled: '已取消',
}

const RUN_STATUS: Record<TuiWorkflowRun['status'], string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const JOB_STATUS: Record<TuiSchedulerJob['status'], string> = {
  scheduled: '等待触发',
  fired: '已触发',
  cancelled: '已取消',
}

const STEP_GLYPH: Record<TuiReportStepState, string> = {
  pending: '○',
  running: '●',
  done: '✓',
  failed: '✕',
  skipped: '–',
}

const NODE_GLYPH: Record<TuiWorkflowNodeProgress['status'], string> = {
  pending: '○',
  running: '●',
  completed: '✓',
  failed: '✕',
  skipped: '–',
}

/** The right edge of a stage row: nothing for an unstarted node. */
function stageSide(node: TuiWorkflowNodeProgress): string {
  if (node.status === 'running') return '运行中'
  if (node.status === 'failed') return '失败'
  if (node.status === 'skipped') return '跳过'
  if (node.status !== 'completed') return ''
  const ms = stageDurationMs(node)
  // Sub-second stages are noise in a 280px column; the count already says
  // they finished.
  return ms === null || ms < 1_000 ? '' : duration(ms)
}

/** One line for everything the compact window folded away. */
function stageSummary(view: ReturnType<typeof stageView>): string {
  const parts: string[] = []
  if (view.hiddenDone > 0) parts.push(`更早完成 ${view.hiddenDone} 个`)
  if (view.hiddenPending > 0) parts.push(`待运行 ${view.hiddenPending} 个节点`)
  return parts.length > 0 ? `… ${parts.join(' · ')}` : ''
}

type Tone = 'running' | 'waiting' | 'ok' | 'warn' | 'bad' | 'idle'

function toneOf(item: SidePaneItem): Tone {
  if (item.kind === 'report') {
    const status = item.report.status
    return status === 'running'
      ? 'running'
      : status === 'done'
        ? 'ok'
        : status === 'partial'
          ? 'warn'
          : status === 'failed'
            ? 'bad'
            : 'idle'
  }
  if (item.kind === 'task') {
    const status = item.run.status
    return status === 'queued'
      ? 'waiting'
      : status === 'running'
        ? 'running'
        : status === 'completed'
          ? 'ok'
          : status === 'failed'
            ? 'bad'
            : 'idle'
  }
  return item.job.status === 'scheduled' ? 'waiting' : item.job.status === 'fired' ? 'ok' : 'idle'
}

function statusLabel(item: SidePaneItem): string {
  if (item.kind === 'report') return REPORT_STATUS[item.report.status] ?? item.report.status
  if (item.kind === 'task') return RUN_STATUS[item.run.status] ?? item.run.status
  return JOB_STATUS[item.job.status] ?? item.job.status
}

const KIND_LABEL: Record<SidePaneItem['kind'], string> = {
  report: '汇报',
  task: '任务',
  schedule: '定时',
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

function clock(value: string | undefined): string {
  if (!value) return ''
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString() : value
}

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

type SidePaneTab = 'design' | 'feed'

const TAB_KEY_PREFIX = 'waw.sidePaneTab.'

function storedTab(sessionId: string): SidePaneTab | null {
  try {
    const value = localStorage.getItem(`${TAB_KEY_PREFIX}${sessionId}`)
    return value === 'design' || value === 'feed' ? value : null
  } catch {
    return null
  }
}

function rememberTab(sessionId: string, tab: SidePaneTab): void {
  try {
    localStorage.setItem(`${TAB_KEY_PREFIX}${sessionId}`, tab)
  } catch {
    /* a preference is a nicety; blocked storage must not break the pane */
  }
}

function isDemoMode(): boolean {
  const flag = (import.meta.env.VITE_DESKTOP_DEMO as string | undefined)?.trim()
  return flag === '1' || flag === 'true'
}

export function SidePane({ onClose }: { onClose: () => void }) {
  const { session } = useDesktop()
  useSyncExternalStore(subscribeReports, getReportsVersion, getReportsVersion)
  useSyncExternalStore(subscribeSidePane, getSidePaneVersion, getSidePaneVersion)
  useSyncExternalStore(subscribeDesignTrees, getDesignTreeVersion, getDesignTreeVersion)

  const items = sidePaneItems(session.id)
  const designTree = readDesignTreeFor(session.id) ?? (isDemoMode() ? DEMO_DESIGN_TREE : null)
  const awaiting = designTree
    ? designTree.nodes.filter((node) => node.status === 'awaiting_confirmation').length
    : 0
  const [tab, setTab] = useState<SidePaneTab>(() =>
    storedTab(session.id) === 'feed' ? 'feed' : designTree ? 'design' : 'feed',
  )
  const designRef = useRef(designTree !== null)

  // Switching conversation re-reads that conversation's own choice. A session
  // that has a tree opens on it unless the reader chose 「动态」 there before.
  useEffect(() => {
    const preferred = storedTab(session.id)
    const hasTree = designTree !== null
    setTab(preferred === 'feed' ? 'feed' : hasTree ? 'design' : 'feed')
  }, [session.id])

  // The model's first tree of this conversation: show it, unless the reader
  // explicitly picked 「动态」 for this session. The pane itself is opened by the
  // `design_tree_updated` frame's reveal.
  useEffect(() => {
    const hasTree = designTree !== null
    if (hasTree && !designRef.current && storedTab(session.id) !== 'feed') setTab('design')
    designRef.current = hasTree
  }, [designTree, session.id])

  function chooseTab(next: SidePaneTab) {
    setTab(next)
    rememberTab(session.id, next)
  }
  const error = sidePaneError()
  const [overrides, setOverrides] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const ids = items.map((item) => item.id).join('|')
  // Only while something can change on screen — countdowns, progress, elapsed.
  const ticking = items.some((item) => isLiveItem(item) || item.kind === 'schedule')
  useEffect(() => {
    if (!ticking) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [ticking])

  // Seen while on screen: a block that lands now is not "unread" later.
  useEffect(() => {
    if (ids) markSidePaneSeen(session.id)
  }, [ids, session.id])

  // Drop choices for blocks that no longer exist, so a reused id starts fresh.
  useEffect(() => {
    const alive = new Set(ids ? ids.split('|') : [])
    setOverrides((prev) => {
      const kept = Object.fromEntries(Object.entries(prev).filter(([id]) => alive.has(id)))
      return Object.keys(kept).length === Object.keys(prev).length ? prev : kept
    })
  }, [ids])

  const defaults = useMemo(() => {
    const open = items.filter(isLiveItem).map((item) => item.id)
    for (const item of items) {
      if (open.length >= EXPAND_LIMIT) break
      if (!open.includes(item.id)) open.push(item.id)
    }
    return new Set(open)
  }, [items])

  const stop = useCallback(async (run: TuiWorkflowRun) => {
    if (!isTuiHostConnected()) return
    setBusy(run.id)
    try {
      await tuiCancelWorkflowRun(run.id)
      await refreshSidePane()
    } finally {
      setBusy(null)
    }
  }, [])

  if (!designTree && items.length === 0) return null

  const live = items.filter(isLiveItem).length
  const isOpen = (id: string): boolean => overrides[id] ?? defaults.has(id)
  const showDesign = designTree !== null && tab === 'design'
  const meta = showDesign
    ? awaiting > 0
      ? `${awaiting} 待确认`
      : `${designTree?.nodes.filter((node) => node.status === 'done').length ?? 0}/${designTree?.nodes.length ?? 0} 已确认`
    : live > 0
      ? `${live} 进行中`
      : `${items.length} 块`

  return (
    <aside className="side-pane" aria-label="设计树与任务汇报">
      <header className="side-pane-head">
        {designTree ? (
          <div className="side-pane-tabs" role="tablist" aria-label="副栏视图">
            <Tip label="设计树">
              <button
                type="button"
                role="tab"
                className="side-pane-tab"
                aria-selected={tab === 'design'}
                aria-label="设计树"
                onClick={() => chooseTab('design')}
              >
                <Icon name="tree" size={13} />
              </button>
            </Tip>
            <Tip label="任务与汇报">
              <button
                type="button"
                role="tab"
                className="side-pane-tab"
                aria-selected={tab === 'feed'}
                aria-label="任务与汇报"
                onClick={() => chooseTab('feed')}
              >
                <Icon name="tasks" size={13} />
              </button>
            </Tip>
          </div>
        ) : (
          <strong>任务与汇报</strong>
        )}
        <span className="side-pane-meta">{meta}</span>
        <button
          type="button"
          className="side-pane-close"
          aria-label="关闭副栏"
          title="关闭"
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {error ? <p className="side-pane-error">{error}</p> : null}
      {showDesign ? (
        <div className="side-pane-design" role="tabpanel" aria-label="设计树">
          <DesignTreePanel sessionId={session.id} />
        </div>
      ) : (
        <div
          className="side-pane-list"
          role={designTree ? 'tabpanel' : undefined}
          aria-label={designTree ? '任务与汇报' : undefined}
        >
          {items.map((item) => (
            <SideBlock
              key={item.id}
              item={item}
              open={isOpen(item.id)}
              now={now}
              busy={busy}
              onToggle={() => setOverrides((prev) => ({ ...prev, [item.id]: !isOpen(item.id) }))}
              onStop={() => {
                if (item.kind === 'task') void stop(item.run)
              }}
            />
          ))}
          {items.length === 0 ? <p className="side-pane-empty">还没有任务与汇报。</p> : null}
        </div>
      )}
    </aside>
  )
}

function SideBlock({
  item,
  open,
  now,
  busy,
  onToggle,
  onStop,
}: {
  item: SidePaneItem
  open: boolean
  now: number
  busy: string | null
  onToggle: () => void
  onStop: () => void
}) {
  const title =
    item.kind === 'report'
      ? item.report.title
      : item.kind === 'task'
        ? item.run.label || item.name
        : item.job.task
  const count =
    item.kind === 'report' && item.report.steps?.length
      ? `${item.report.steps.filter((s) => s.state === 'done' || s.state === 'skipped').length}/${item.report.steps.length}`
      : item.kind === 'task' && item.run.progress
        ? `${item.run.progress.done}/${item.run.progress.total}`
        : null

  return (
    <section className="side-block" data-kind={item.kind} data-tone={toneOf(item)}>
      <button
        type="button"
        className="side-block-head"
        onClick={onToggle}
        aria-expanded={open}
        title={open ? '收起' : '展开'}
      >
        <i className="side-dot" aria-hidden="true" />
        <span className="side-title">{title}</span>
        <span className="side-kind">{KIND_LABEL[item.kind]}</span>
        {count ? <span className="side-count">{count}</span> : null}
        <span className="side-chevron" aria-hidden="true">
          {open ? '▾' : '▸'}
        </span>
      </button>

      {open ? (
        <div className="side-block-body">
          <SideBlockBody item={item} now={now} busy={busy} onStop={onStop} />
        </div>
      ) : (
        <div className="side-block-peek">
          <span className="side-status">{statusLabel(item)}</span>
          <span className="side-peek-text">{peek(item, now)}</span>
          <span className="side-age">{elapsed(now - item.at)}</span>
        </div>
      )}
    </section>
  )
}

/** One line of context for a folded block. */
function peek(item: SidePaneItem, now: number): string {
  if (item.kind === 'report') {
    const summary = item.report.summary?.trim() ?? ''
    return item.report.note ?? summary.split('\n')[0]?.slice(0, 90) ?? ''
  }
  if (item.kind === 'task') {
    if (item.run.error) return item.run.error
    const current = currentWorkflowNode(item.run)
    const progress = workflowProgress(item.run)
    const parts: string[] = []
    if (current && item.run.status === 'running') parts.push(workflowNodeLabel(current))
    if (progress.total > 0) parts.push(`节点 ${progress.done}/${progress.total}`)
    return parts.join(' · ') || item.name
  }
  const job = item.job
  return job.status === 'scheduled'
    ? `${formatCountdown(job.runAt, now)} · ${job.task}`
    : `${job.lastError ?? job.note ?? job.task}`
}

function SideBlockBody({
  item,
  now,
  busy,
  onStop,
}: {
  item: SidePaneItem
  now: number
  busy: string | null
  onStop: () => void
}) {
  if (item.kind === 'report') return <ReportBody report={item.report} now={now} />
  if (item.kind === 'task') return <TaskBody run={item.run} busy={busy} onStop={onStop} now={now} />
  return <ScheduleBody job={item.job} now={now} />
}

function ReportBody({ report, now }: { report: TuiReport; now: number }) {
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

  return (
    <>
      <div className="side-block-line">
        <span className="side-status">{REPORT_STATUS[report.status]}</span>
        <span className="side-age">
          {report.status === 'running'
            ? duration(now - report.createdAt)
            : elapsed(now - report.updatedAt)}
        </span>
      </div>

      {report.note ? <p className="side-note">{report.note}</p> : null}

      {steps.length > 0 ? (
        <>
          <div className="side-progress" aria-hidden="true">
            <i style={{ width: `${pct}%` }} />
          </div>
          <ol className="side-steps">
            {steps.map((step) => (
              <li key={step.key} className="side-step" data-state={step.state}>
                <span className="side-step-glyph" aria-hidden="true">
                  {STEP_GLYPH[step.state]}
                </span>
                <span className="side-step-text">
                  <span className="side-step-label">{step.label}</span>
                  {step.detail ? <span className="side-step-detail">{step.detail}</span> : null}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}

      {(report.facts?.length ?? 0) > 0 ? (
        <div className="side-facts">
          {report.facts?.map((fact) => (
            <div key={`${fact.label}:${fact.value}`} className="side-fact" data-tone={fact.tone}>
              <span className="side-fact-value">{fact.value}</span>
              <span className="side-fact-label">{fact.label}</span>
            </div>
          ))}
        </div>
      ) : null}

      {summary ? (
        <div className="side-summary">
          <MarkdownBody text={summary} />
        </div>
      ) : null}

      {(report.artifacts?.length ?? 0) > 0 ? (
        <div className="side-artifacts">
          <span className="side-section-label">产物</span>
          {report.artifacts?.map((artifact) => (
            <div
              key={`${artifact.label}:${artifact.path ?? artifact.url ?? ''}`}
              className="side-artifact"
              title={artifact.note ?? artifact.path ?? artifact.url ?? artifact.label}
            >
              <span className="side-artifact-label">{artifact.label}</span>
              {(artifact.path ?? artifact.url) ? (
                <code className="side-artifact-path">{artifact.path ?? artifact.url}</code>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {!hasBody ? <p className="side-empty">还没有内容</p> : null}
    </>
  )
}

function TaskBody({
  run,
  busy,
  onStop,
  now,
}: {
  run: TuiWorkflowRun
  busy: string | null
  onStop: () => void
  now: number
}) {
  const [allStages, setAllStages] = useState(false)
  const progress = workflowProgress(run)
  const current = currentWorkflowNode(run)
  const stages = stageView(run.nodes ?? [], { expanded: allStages })
  const output = outputText(run)
  const terminal =
    run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled'
  return (
    <>
      <div className="side-block-line">
        <span className="side-status">
          {RUN_STATUS[run.status]}
          {current && !terminal ? ` · ${workflowNodeLabel(current)}` : ''}
        </span>
        <span className="side-age">
          {terminal
            ? `${clock(run.createdAt)}${run.endedAt ? ` → ${clock(run.endedAt)}` : ''}`
            : `${run.status === 'queued' ? '排队' : '运行'} ${duration(workflowElapsedMs(run, now))}`}
        </span>
      </div>

      {progress.total > 0 ? (
        <div className="side-task-progress-row">
          <div className="side-progress" aria-label={`节点 ${progress.done}/${progress.total}`}>
            <i
              style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
            />
          </div>
          <span className="side-task-progress-count">
            {progress.done}/{progress.total}
          </span>
        </div>
      ) : null}

      {stages.rows.length > 0 ? (
        <ol className="side-steps side-stages" aria-label="阶段进度">
          {stages.rows.map((node) => (
            <li
              key={node.id}
              className="side-step"
              data-state={node.status === 'completed' ? 'done' : node.status}
            >
              <span className="side-step-glyph" aria-hidden="true">
                {NODE_GLYPH[node.status]}
              </span>
              <span className="side-step-text">
                <span className="side-step-label">{workflowNodeLabel(node)}</span>
              </span>
              <span className="side-step-side">{stageSide(node)}</span>
            </li>
          ))}
          {stages.truncated || allStages ? (
            <li className="side-stage-more">
              {allStages ? null : (
                <span className="side-stage-more-text">{stageSummary(stages)}</span>
              )}
              <button
                type="button"
                className="side-stage-toggle"
                onClick={() => setAllStages((value) => !value)}
              >
                {allStages ? '收起' : '全部展开'}
              </button>
            </li>
          ) : null}
        </ol>
      ) : null}

      {run.error ? <p className="side-note error">{run.error}</p> : null}
      {run.wakeError ? (
        <p className="side-note">唤醒未送达：{run.wakeError}</p>
      ) : run.notified ? (
        <p className="side-note">
          报告已交给会话{terminal && run.status === 'completed' ? '（忙时排队）' : ''}
        </p>
      ) : null}

      <pre className="side-output">{output || (terminal ? '（无输出）' : '运行中…')}</pre>

      <div className="side-actions">
        {!terminal ? (
          <button type="button" className="side-action" disabled={busy === run.id} onClick={onStop}>
            取消
          </button>
        ) : null}
      </div>
    </>
  )
}

function ScheduleBody({ job, now }: { job: TuiSchedulerJob; now: number }) {
  const at = job.status === 'scheduled' ? job.runAt : (job.firedAt ?? job.cancelledAt ?? job.runAt)
  const reason = job.lastError ?? job.note
  return (
    <>
      <div className="side-block-line">
        <span className="side-status">{JOB_STATUS[job.status]}</span>
        <span className="side-age">
          {job.status === 'scheduled' ? formatCountdown(job.runAt, now) : formatScheduleAt(at, now)}
        </span>
      </div>
      <p className="side-note">{job.task}</p>
      <p className="side-meta">
        {formatScheduleAt(at, now)} · {repeatLabel(job.intervalMs)}
        {job.fireCount && job.fireCount > 1 ? ` · 已触发 ${job.fireCount} 次` : ''}
        {job.restored ? ' · 重启恢复' : ''}
      </p>
      {reason ? <p className={job.lastError ? 'side-note error' : 'side-note'}>{reason}</p> : null}
    </>
  )
}
