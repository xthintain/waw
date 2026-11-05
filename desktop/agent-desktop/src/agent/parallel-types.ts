/**
 * A parallel child session, as the host reports it.
 *
 * Mirrors `tui/src/feed/parallel/types.ts`. The child is a real conversation,
 * but the desktop never lists it as a top-level chat: the rail, the inline
 * card and the drawer all read this record and open the child's JSONL by id.
 */
export type ParallelStatus =
  'starting' | 'running' | 'waiting_lock' | 'awaiting_hitl' | 'done' | 'failed' | 'interrupted'

export type ParallelConflict = {
  kind: 'file' | 'resource'
  target: string
  owner: 'main' | 'parallel'
  ownerId: string
  reason: string
  at: number
}

export type ParallelLockView = {
  resource: string
  owner: 'main' | 'parallel'
  ownerId: string
  since: number
  ttlMs?: number
}

export type ParallelFile = {
  path: string
  added: number
  removed: number
  note?: string
  updatedAt?: number
  unverified?: boolean
}

export type ParallelTask = {
  id: string
  parentId: string
  title: string
  prompt: string
  status: ParallelStatus
  model?: string
  reasoning?: string
  createdAt: number
  startedAt: number
  endedAt?: number
  requestId?: string
  activity?: string
  files: ParallelFile[]
  conflicts: ParallelConflict[]
  locks: ParallelLockView[]
  summary?: string
  summarySource: 'tool' | 'fallback' | 'none'
  verification?: string
  remaining?: string
  mergedAt?: number
  seen?: boolean
  error?: string
}

/** The block merged into the parent transcript when a child settles. */
export type ParallelResultBlock = {
  kind: 'parallel'
  childId: string
  title: string
  prompt: string
  status: ParallelStatus
  summary?: string
  summarySource: 'tool' | 'fallback' | 'none'
  files: ParallelFile[]
  conflicts?: string[]
  startedAt: number
  endedAt?: number
  mergedAt: number
}

export function isParallelStatus(value: unknown): value is ParallelStatus {
  return (
    value === 'starting' ||
    value === 'running' ||
    value === 'waiting_lock' ||
    value === 'awaiting_hitl' ||
    value === 'done' ||
    value === 'failed' ||
    value === 'interrupted'
  )
}

export function isParallelTask(value: unknown): value is ParallelTask {
  if (!value || typeof value !== 'object') return false
  const task = value as Partial<ParallelTask>
  return (
    typeof task.id === 'string' &&
    typeof task.parentId === 'string' &&
    typeof task.title === 'string' &&
    isParallelStatus(task.status) &&
    Array.isArray(task.files)
  )
}
