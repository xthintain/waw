/**
 * Which stages a compact run view shows.
 *
 * A run can have dozens of nodes; the pane is 300px wide and the reader needs
 * one thing from it — where the run is now. The compact window keeps the last
 * few finished stages (the trail that explains the current one), the running
 * stage and the next stage, and folds the rest into two counts. "全部展开"
 * asks this function for every node instead.
 *
 * Node order is the graph's own order (the host builds it from the validated
 * topological order); nothing here re-sorts by status, because that would make
 * the stage list stop matching the run.
 */
import type { TuiWorkflowNodeProgress } from '../agent/tui-types'

/** Finished stages kept in the compact window. */
export const STAGE_DONE_LIMIT = 6

const DONE = new Set<TuiWorkflowNodeProgress['status']>(['completed', 'skipped'])

export interface StageView {
  rows: TuiWorkflowNodeProgress[]
  /** Finished stages folded below the window. */
  hiddenDone: number
  /** Stages not started yet, folded below the window. */
  hiddenPending: number
  /** True when the compact view hides at least one node. */
  truncated: boolean
}

export function stageView(
  nodes: readonly TuiWorkflowNodeProgress[],
  opts: { expanded?: boolean; doneLimit?: number } = {},
): StageView {
  const empty: StageView = { rows: [], hiddenDone: 0, hiddenPending: 0, truncated: false }
  if (nodes.length === 0) return empty
  if (opts.expanded) return { rows: [...nodes], hiddenDone: 0, hiddenPending: 0, truncated: false }

  const limit = Math.max(0, Math.floor(opts.doneLimit ?? STAGE_DONE_LIMIT))
  const doneIndexes = nodes
    .map((node, index) => (DONE.has(node.status) ? index : -1))
    .filter((index) => index >= 0)
  const keepDone = new Set(limit > 0 ? doneIndexes.slice(-limit) : [])

  // The running node is the point of the window; a failure is shown even when
  // it is not the current node (the run stops there).
  const pinned = new Set(
    nodes
      .map((node, index) => (node.status === 'running' || node.status === 'failed' ? index : -1))
      .filter((index) => index >= 0),
  )
  // First stage that has not started: what happens next.
  const nextPending = nodes.findIndex((node) => node.status === 'pending')

  const rows: TuiWorkflowNodeProgress[] = []
  let hiddenDone = 0
  let hiddenPending = 0
  nodes.forEach((node, index) => {
    if (DONE.has(node.status)) {
      if (keepDone.has(index)) rows.push(node)
      else hiddenDone += 1
      return
    }
    if (pinned.has(index) || index === nextPending) {
      rows.push(node)
      return
    }
    if (node.status === 'pending') hiddenPending += 1
    else rows.push(node)
  })

  return { rows, hiddenDone, hiddenPending, truncated: hiddenDone + hiddenPending > 0 }
}

/** A finished stage's span, when the host recorded both ends. */
export function stageDurationMs(node: TuiWorkflowNodeProgress): number | null {
  if (!node.startedAt || !node.endedAt) return null
  const start = Date.parse(node.startedAt)
  const end = Date.parse(node.endedAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  return end - start
}
