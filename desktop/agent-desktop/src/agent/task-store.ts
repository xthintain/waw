/**
 * Background task state for the desktop shell.
 *
 * The host's `tasks` module owns the truth (a `TaskRegistry`); this store is the
 * desktop's mirror of what it pushes. Two rules keep the mirror honest:
 *
 *  - The push (`task_updated`) is the *only* live source. A notice that was
 *    queued into a busy run arrives as an ordinary user message and is not
 *    re-broadcast as a block, so a row redrawn from the transcript would go
 *    stale the moment the model read it.
 *  - Updates apply monotonically by `endedAt`: a replayed or out-of-order
 *    `running` frame must never resurrect a task the user already saw finish.
 *
 * Like the workflow-run store, only summaries are held. Output stays on the
 * host (`GET /tasks/output`), fetched when a panel actually shows it.
 */
import type { TuiTaskStatus, TuiTaskSummary } from './tui-types'
import { tuiFetchTasks } from './tui-host-api'

const TERMINAL: ReadonlySet<TuiTaskStatus> = new Set<TuiTaskStatus>([
  'done',
  'failed',
  'killed',
  'lost',
])

export function isTaskSettled(task: Pick<TuiTaskSummary, 'status'>): boolean {
  return TERMINAL.has(task.status)
}

const tasks = new Map<string, TuiTaskSummary>()
/** Per-session instant the user last looked at the task list (local only). */
const seenAt = new Map<string, number>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

/** Snapshot for `useSyncExternalStore`; bumps on every change. */
export function getTasksVersion(): number {
  return version
}

export function subscribeTasks(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const STATUSES: ReadonlySet<string> = new Set<string>([
  'running',
  'done',
  'failed',
  'killed',
  'lost',
])

/**
 * A row from the wire, narrowed. The host is local and trusted, but a frame
 * also arrives from an older host build after the desktop updated: an unknown
 * shape is dropped instead of painting an empty row.
 */
export function parseTaskSummary(value: unknown): TuiTaskSummary | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.command !== 'string') return null
  if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) return null
  return raw as unknown as TuiTaskSummary
}

/**
 * A settled row is final. Replaying an older frame at it would flip the badge
 * back to "running" and lose the output the user is about to read.
 */
function stale(incoming: TuiTaskSummary, existing: TuiTaskSummary): boolean {
  const wasSettled = isTaskSettled(existing)
  const isSettled = isTaskSettled(incoming)
  if (wasSettled && !isSettled) return true
  if (wasSettled && isSettled && existing.endedAt && incoming.endedAt) {
    return Date.parse(incoming.endedAt) < Date.parse(existing.endedAt)
  }
  return false
}

/** Fields a re-render cares about; counters alone do not redraw anything. */
function sameRow(a: TuiTaskSummary, b: TuiTaskSummary): boolean {
  return (
    a.status === b.status &&
    a.endedAt === b.endedAt &&
    a.delivered === b.delivered &&
    a.wake === b.wake &&
    a.logTruncated === b.logTruncated &&
    a.timedOut === b.timedOut &&
    a.exitCode === b.exitCode &&
    a.error === b.error
  )
}

export function applyTaskUpdate(value: unknown): void {
  const task = parseTaskSummary(value)
  if (!task) return
  const existing = tasks.get(task.id)
  if (existing && stale(task, existing)) return
  if (existing && sameRow(existing, task)) return
  tasks.set(task.id, task)
  emit()
}

export function taskById(id: string): TuiTaskSummary | undefined {
  return tasks.get(id)
}

/** Newest first: a conversation's tasks read like a short activity log. */
export function sessionTasks(sessionId: string): TuiTaskSummary[] {
  const rows: TuiTaskSummary[] = []
  for (const task of tasks.values()) {
    if (task.sessionId === sessionId) rows.push(task)
  }
  return rows.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

/** Rows of every conversation; the panel's "all" view. */
export function allTasks(): TuiTaskSummary[] {
  return [...tasks.values()].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

export function runningTasks(sessionId?: string): TuiTaskSummary[] {
  return allTasks().filter(
    (task) =>
      task.status === 'running' && (sessionId === undefined || task.sessionId === sessionId),
  )
}

/**
 * Settled after the user last looked at this conversation's list. Purely
 * presentational: the host's `delivered` means the *model* has read it.
 */
export function hasFreshSettlements(sessionId: string): boolean {
  const since = seenAt.get(sessionId) ?? 0
  return sessionTasks(sessionId).some((task) => {
    if (!isTaskSettled(task)) return false
    const at = task.endedAt ? Date.parse(task.endedAt) : 0
    return at > since
  })
}

export function markTasksSeen(sessionId: string): void {
  seenAt.set(sessionId, Date.now())
  emit()
}

/**
 * When the TUI host process restarts, no shell job from the old process can
 * still be running inside it. Mark any locally cached `running` rows `lost`
 * immediately so the strip does not show dead spinners while waiting for the
 * new host's snapshot or `hydrateTasks`.
 */
export function markTasksLostOnRestart(): void {
  let changed = false
  const endedAt = new Date().toISOString()
  for (const [id, task] of tasks) {
    if (task.status !== 'running') continue
    tasks.set(id, {
      ...task,
      status: 'lost',
      error: task.error ?? 'TUI 宿主已重启，后台任务状态已失效',
      endedAt: task.endedAt ?? endedAt,
    })
    changed = true
  }
  if (changed) emit()
}

/**
 * Fetch this conversation's rows from the host and merge them in.
 *
 * The event stream already replays them on connect; this exists for the case
 * the stream is up but the tab opened later, and for a manual refresh. A
 * failure returns `null` so the caller can stay quiet instead of showing an
 * error for a panel nobody opened.
 */
export async function hydrateTasks(sessionId: string): Promise<number | null> {
  const rows = await tuiFetchTasks(sessionId)
  if (!rows) return null
  const seen = new Set<string>()
  for (const row of rows) {
    const parsed = parseTaskSummary(row)
    if (parsed) seen.add(parsed.id)
    applyTaskUpdate(row)
  }
  // Reconcile any locally cached `running` row for this session that the host
  // no longer knows about (e.g. lost or pruned across a restart).
  let reconciled = false
  const endedAt = new Date().toISOString()
  for (const [id, task] of tasks) {
    if (task.sessionId !== sessionId || task.status !== 'running' || seen.has(id)) continue
    tasks.set(id, {
      ...task,
      status: 'lost',
      error: task.error ?? '后端已无此运行中任务',
      endedAt: task.endedAt ?? endedAt,
    })
    reconciled = true
  }
  if (reconciled) emit()
  return rows.length
}

/** Tests only. */
export function resetTaskStore(): void {
  tasks.clear()
  seenAt.clear()
  listeners.clear()
  version = 0
}
