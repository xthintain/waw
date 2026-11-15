/**
 * Live workflow runs, as the in-chat progress card reads them.
 *
 * `workflow_run_updated` carries only a run id and a status — enough to know
 * something moved, not enough to paint `done/total` or the current node. The
 * run's own record stays in the host's memory and is fetched from
 * `/workflow/runs`, so this store is a short-lived mirror: it refreshes on each
 * push (coalesced, because a fan-out emits one frame per node) and drops what
 * the host no longer lists.
 *
 * The tool's result JSON is the fallback: it is the run summary as submitted,
 * which is enough for a card opened by a client that joined late.
 */
import { tuiFetchWorkflowRuns } from './tui-host-api'
import type { TuiWorkflowRun } from './tui-types'

/** A burst of node frames becomes one request; the first one is the schedule. */
export const WORKFLOW_RUNS_REFRESH_MS = 250

const runs = new Map<string, TuiWorkflowRun>()
const listeners = new Set<() => void>()
const pending = new Map<string, ReturnType<typeof setTimeout>>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getWorkflowRunCardsVersion(): number {
  return version
}

export function subscribeWorkflowRunCards(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function workflowRunById(id: string | undefined): TuiWorkflowRun | undefined {
  return id ? runs.get(id) : undefined
}

/** Merge one run (a fetch result or the tool's submitted summary). */
export function upsertWorkflowRun(run: TuiWorkflowRun): void {
  const existing = runs.get(run.id)
  if (existing === run) return
  runs.set(run.id, run)
  emit()
}

/**
 * Replace one conversation's runs with the host's list.
 *
 * `null` means the host could not answer (unreachable, module off): the mirror
 * is left as it was rather than pretending every run vanished.
 */
export async function refreshWorkflowRuns(sessionId: string): Promise<void> {
  if (!sessionId) return
  const list = await tuiFetchWorkflowRuns(sessionId)
  if (list === null) return
  const seen = new Set<string>()
  for (const run of list) {
    seen.add(run.id)
    runs.set(run.id, run)
  }
  let removed = false
  for (const [id, run] of runs) {
    if (run.sessionId === sessionId && !seen.has(id)) {
      runs.delete(id)
      removed = true
    }
  }
  if (list.length > 0 || removed) emit()
}

/** Coalesce the burst of `workflow_run_updated` frames into one fetch. */
export function requestWorkflowRunsRefresh(sessionId: string): void {
  if (!sessionId) return
  if (pending.has(sessionId)) return
  const timer = setTimeout(() => {
    pending.delete(sessionId)
    void refreshWorkflowRuns(sessionId)
  }, WORKFLOW_RUNS_REFRESH_MS)
  pending.set(sessionId, timer)
}

/** A host restart voids its in-memory runs; the new host re-announces its own. */
export function clearWorkflowRunCards(): void {
  for (const timer of pending.values()) clearTimeout(timer)
  pending.clear()
  if (runs.size === 0) return
  runs.clear()
  emit()
}

/** Tests only. */
export function resetWorkflowRunCards(): void {
  for (const timer of pending.values()) clearTimeout(timer)
  pending.clear()
  runs.clear()
  listeners.clear()
  version = 0
}
