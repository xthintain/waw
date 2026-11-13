/**
 * Wording and numbers for workflow runs, shared by the in-chat progress card
 * and the tasks panel so the same run cannot read differently in the two
 * places. The host's run record stays the only source of state.
 */
import type {
  TuiWorkflowNodeProgress,
  TuiWorkflowRun,
  TuiWorkflowRunStatus,
} from '../agent/tui-types'

export const WORKFLOW_STATUS_LABEL: Record<TuiWorkflowRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

/** `data-tone` values the CSS colours: one per status family. */
export function workflowTone(status: TuiWorkflowRunStatus): 'run' | 'ok' | 'err' | 'muted' {
  if (status === 'running' || status === 'queued') return 'run'
  if (status === 'completed') return 'ok'
  if (status === 'failed') return 'err'
  return 'muted'
}

export function isTerminalRun(status: TuiWorkflowRunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

/** Running runs measure to now; settled ones use the host's two timestamps. */
export function workflowElapsedMs(run: TuiWorkflowRun, now = Date.now()): number {
  const start = Date.parse(run.createdAt)
  if (!Number.isFinite(start)) return 0
  const end = run.endedAt ? Date.parse(run.endedAt) : now
  return Math.max(0, (Number.isFinite(end) ? end : now) - start)
}

/** `done/total` as the host reports it; nodes are the fallback. */
export function workflowProgress(run: TuiWorkflowRun): { done: number; total: number } {
  if (run.progress) return run.progress
  const nodes = run.nodes ?? []
  return {
    done: nodes.filter((node) => node.status === 'completed' || node.status === 'skipped').length,
    total: nodes.length,
  }
}

/** The node the run is on, by class type — an id alone tells the reader nothing. */
export function currentWorkflowNode(run: TuiWorkflowRun): TuiWorkflowNodeProgress | undefined {
  const nodes = run.nodes ?? []
  if (run.currentNodeId) {
    const found = nodes.find((node) => node.id === run.currentNodeId)
    if (found) return found
  }
  return nodes.find((node) => node.status === 'running')
}

export function workflowNodeLabel(node: TuiWorkflowNodeProgress): string {
  const type = node.classType.trim()
  return type ? `${type} · ${node.id}` : node.id
}

/**
 * The run's result as one readable block: the report output when the template
 * names one, the first string output, else compact JSON.
 */
export function workflowOutputText(run: TuiWorkflowRun, max = 600): string {
  const outputs = run.outputs ?? {}
  const values = Object.values(outputs)
  // A prose output beats a number or a flag: `{count: 3, text: "…"}` should
  // read as the report, not as "3".
  const first =
    outputs.report ??
    values.find((value) => typeof value === 'string') ??
    values.find((v) => v != null)
  let text = ''
  if (typeof first === 'string') text = first
  else if (first != null) {
    try {
      text = JSON.stringify(first, null, 2)
    } catch {
      text = String(first)
    }
  }
  const flat = text.trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
