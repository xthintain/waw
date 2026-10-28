/**
 * Workflow run statuses pushed by the host.
 *
 * The workflow mechanism emits `workflow_run_updated` for every state change.
 * The web agent uses that push to retire its polling loop the moment a run
 * reaches a terminal state; this store is the desktop's equivalent, and the
 * workflow page (Phase E) reads `statusOf` to decide whether to keep refreshing.
 *
 * Only the status is held: the run's graph, outputs and progress stay on the
 * host's module api, so a client that reconnects can fetch the truth instead of
 * accumulating a second copy here.
 */
export type WorkflowRunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

const statuses = new Map<string, WorkflowRunStatus>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

/** Snapshot for `useSyncExternalStore`; bumps on every status change. */
export function getWorkflowRunsVersion(): number {
  return version
}

export function applyWorkflowRunUpdate(runId: string, status: WorkflowRunStatus): void {
  if (!runId) return
  if (statuses.get(runId) === status) return
  statuses.set(runId, status)
  emit()
}

export function workflowRunStatus(runId: string): WorkflowRunStatus | undefined {
  return statuses.get(runId)
}

export function isTerminalWorkflowStatus(status: WorkflowRunStatus | undefined): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

export function subscribeWorkflowRuns(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Tests only. */
export function resetWorkflowRuns(): void {
  statuses.clear()
  listeners.clear()
  version = 0
}
