/**
 * A workflow run inside the conversation.
 *
 * The generic tool row can only say "workflow::run finished"; the run itself
 * keeps going in the host after the call returns, and its progress is the one
 * thing the reader needs mid-task. This card follows the run through
 * `workflow-run-cards` (fed by `workflow_run_updated` + `/workflow/runs`),
 * showing `done/total`, the node it is on and, once settled, the output.
 *
 * Collapsed by default: the head is the status line, the body is the audit
 * trail (node list, error, output) for when the reader wants it.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  getWorkflowRunCardsVersion,
  requestWorkflowRunsRefresh,
  subscribeWorkflowRunCards,
  workflowRunById,
} from '../agent/workflow-run-cards'
import type { TuiWorkflowRun } from '../agent/tui-types'
import {
  currentWorkflowNode,
  isTerminalRun,
  WORKFLOW_STATUS_LABEL,
  workflowElapsedMs,
  workflowNodeLabel,
  workflowOutputText,
  workflowProgress,
  workflowTone,
} from '../lib/workflow-format'
import { useNow } from '../lib/use-now'
import { UiSlot } from '../plugin/UiSlot'
import type { ToolCard } from '../types'
import { formatDuration } from './RunStatus'

const RUN_TOOLS = new Set(['workflow::run', 'workflow::fill_run', 'workflow::explore'])

export function isWorkflowRunTool(name: string): boolean {
  return RUN_TOOLS.has(name)
}

/**
 * The run id from a tool result. The host answers `workflow::run` with the
 * submitted summary (`{ id, status, … }`), so an unparseable or older shape
 * simply means "no card" — the generic row still has the text.
 */
export function workflowRunIdFromResult(result: string): string {
  return runSummaryFromResult(result)?.id ?? ''
}

/**
 * Parsed summaries keyed by the result text.
 *
 * The card re-renders on every workflow frame and on its own clock tick, and
 * it asks for the same immutable result string each time; parsing a run
 * summary (a few nodes, at most a host-truncated 4000 chars) belongs to the
 * first ask only. The bound keeps a long session from holding every result
 * it has ever shown.
 */
const SUMMARY_CACHE_LIMIT = 64
const summaryCache = new Map<string, TuiWorkflowRun | null>()

export function runSummaryFromResult(result: string): TuiWorkflowRun | null {
  if (summaryCache.has(result)) return summaryCache.get(result) ?? null
  const parsed = parseRunSummary(result)
  if (summaryCache.size >= SUMMARY_CACHE_LIMIT) summaryCache.clear()
  summaryCache.set(result, parsed)
  return parsed
}

/**
 * The submitted summary as a run record.
 *
 * The host keeps runs only in memory, so after a restart the transcript still
 * has the card but `/workflow/runs` no longer knows the run. The summary the
 * tool returned is enough to draw the same head and progress instead of an
 * empty shell.
 */
function parseRunSummary(result: string): TuiWorkflowRun | null {
  if (!result.trim().startsWith('{')) return null
  try {
    const value: unknown = JSON.parse(result)
    if (!value || typeof value !== 'object') return null
    const row = value as Record<string, unknown>
    const id =
      typeof row.id === 'string' && row.id
        ? row.id
        : typeof row.runId === 'string' && row.runId
          ? row.runId
          : ''
    if (!id) return null
    const status = row.status
    const run: TuiWorkflowRun = {
      id,
      sessionId: typeof row.sessionId === 'string' ? row.sessionId : '',
      status:
        status === 'queued' ||
        status === 'running' ||
        status === 'completed' ||
        status === 'failed' ||
        status === 'cancelled'
          ? status
          : 'running',
      sandboxMode: 'in-process',
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    }
    if (typeof row.label === 'string') run.label = row.label
    if (typeof row.templateId === 'string') run.templateId = row.templateId
    const progress = row.progress
    if (progress && typeof progress === 'object') {
      const p = progress as Record<string, unknown>
      if (typeof p.done === 'number' && typeof p.total === 'number') {
        run.progress = { done: p.done, total: p.total }
      }
    }
    if (Array.isArray(row.nodes)) {
      run.nodes = row.nodes.flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const node = item as Record<string, unknown>
        if (typeof node.id !== 'string') return []
        const state = node.status
        return [
          {
            id: node.id,
            classType: typeof node.classType === 'string' ? node.classType : '',
            status:
              state === 'running' ||
              state === 'completed' ||
              state === 'failed' ||
              state === 'skipped'
                ? state
                : 'pending',
          },
        ]
      })
    }
    return run
  } catch {
    // Not JSON (a tool error, a truncated read) — no run to follow.
  }
  return null
}

function runName(run: TuiWorkflowRun | undefined): string {
  if (!run) return '工作流'
  return run.label?.trim() || run.templateId?.trim() || '临时图'
}

/** First line of the result, for the closed head of a settled run. */
function firstLine(text: string): string {
  const line = text.split('\n').find((item) => item.trim()) ?? ''
  return line.length > 120 ? `${line.slice(0, 119)}…` : line
}

export function WorkflowRunCard({ tool, sessionId }: { tool: ToolCard; sessionId: string }) {
  useSyncExternalStore(
    subscribeWorkflowRunCards,
    getWorkflowRunCardsVersion,
    getWorkflowRunCardsVersion,
  )
  const runId = workflowRunIdFromResult(tool.result)
  const liveRun = workflowRunById(runId)
  // A host restart forgets its in-memory runs; the transcript still has the
  // summary the tool returned, and that is enough to keep the card honest.
  const snapshot = runId ? runSummaryFromResult(tool.result) : null
  const run = liveRun ?? snapshot ?? undefined
  const [open, setOpen] = useState(false)
  // While the call itself is still in flight the card has no id yet; the poll
  // is what supplies one when the result lands.
  const live = tool.status === 'running' || (run ? !isTerminalRun(run.status) : false)
  // A settled run's clock never moves again (its elapsed comes from
  // `endedAt`), so it gets no ticker at all — only live runs need one.
  const now = useNow(live ? 1_000 : 0)

  useEffect(() => {
    if (liveRun) return
    // Coalesced: a transcript can hold several run cards for one conversation,
    // and they all want the same list.
    requestWorkflowRunsRefresh(sessionId)
  }, [liveRun, runId, sessionId])

  const status =
    run?.status ?? (tool.status === 'error' ? 'failed' : live ? 'running' : 'completed')
  const tone = workflowTone(status)
  const progress = run ? workflowProgress(run) : { done: 0, total: 0 }
  const node = run ? currentWorkflowNode(run) : undefined
  const elapsed = run ? workflowElapsedMs(run, now) : 0
  // Serialising the outputs is the expensive part of a settled card; it only
  // changes when the run record does.
  const output = useMemo(
    () => (run && isTerminalRun(status) ? workflowOutputText(run) : ''),
    [run, status],
  )
  const error = run?.error ?? (tool.status === 'error' ? tool.result.trim() : '')

  return (
    <UiSlot id="tool.workflow-run">
      <article className="wf-card" data-tone={tone} data-status={status}>
        <button
          type="button"
          className="wf-head"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="wf-caret" data-open={open ? '1' : '0'} aria-hidden>
            ▾
          </span>
          <span className="wf-title">{runName(run)}</span>
          <span className="wf-state" data-tone={tone}>
            {WORKFLOW_STATUS_LABEL[status]}
          </span>
          {progress.total > 0 ? (
            <span className="wf-count" aria-label="完成节点">
              {progress.done}/{progress.total}
            </span>
          ) : null}
          {elapsed >= 100 ? <span className="wf-time">{formatDuration(elapsed)}</span> : null}
        </button>

        {progress.total > 0 ? (
          <div
            className="wf-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.done}
          >
            <span
              className="wf-bar-fill"
              data-tone={tone}
              style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
            />
          </div>
        ) : null}

        {/* The line the reader checks mid-run: which node is working now. */}
        {!isTerminalRun(status) && node ? (
          <p className="wf-now">
            <i className="tool-spin" aria-hidden />
            当前节点：{workflowNodeLabel(node)}
          </p>
        ) : null}
        {isTerminalRun(status) && output ? <p className="wf-summary">{firstLine(output)}</p> : null}

        {open ? (
          <div className="wf-body">
            {run?.nodes?.length ? (
              <ol className="wf-nodes">
                {run.nodes.map((item) => (
                  <li key={item.id} data-status={item.status}>
                    <span className="wf-node-dot" aria-hidden />
                    <span className="wf-node-name">{workflowNodeLabel(item)}</span>
                    <span className="wf-node-state">{item.status}</span>
                    {item.error ? <span className="wf-node-error">{item.error}</span> : null}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="wf-empty">该 run 没有节点进度（旧版宿主或临时图）。</p>
            )}
            {error ? <pre className="wf-error">{error}</pre> : null}
            {output ? <pre className="wf-out">{output}</pre> : null}
          </div>
        ) : null}
      </article>
    </UiSlot>
  )
}
