// feed/parallel/types.ts — the wire/state shape of one parallel child session.
import type { FileEditDelta } from '../../agent/file-edit-ledger.js'

export type ParallelStatus =
  'starting' | 'running' | 'waiting_lock' | 'awaiting_hitl' | 'done' | 'failed' | 'interrupted'

export interface ParallelConflict {
  kind: 'file' | 'resource'
  target: string
  /** Who held it when the conflict was seen. */
  owner: 'main' | 'parallel'
  ownerId: string
  reason: string
  at: number
}

export interface ParallelLockView {
  resource: string
  owner: 'main' | 'parallel'
  ownerId: string
  since: number
  ttlMs?: number
}

/** One file the child actually wrote, plus the model's optional note. */
export interface ParallelFile extends FileEditDelta {
  note?: string
  updatedAt?: number
  /** The model named this file but the ledger never saw a write. */
  unverified?: boolean
}

export interface ParallelTask {
  /** The child session id — also its JSONL file name. */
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
  /**
   * A temporary conversation (`/btw`) rather than a delegated task: it runs in
   * its own child session so it is never queued behind the main turn, but it
   * gets no coordinator prompt, no `parallel::*` tools, and its answer is not
   * injected back into the main conversation's context.
   */
  aside?: boolean
}

/** The UI-only block appended to the parent transcript when a child settles. */
export interface ParallelResultBlock {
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

export interface ParallelContextSnapshot {
  parentId: string
  title: string
  status: 'running' | 'idle'
  objective: string
  recentUserTurns: string[]
  currentTool: { name: string; intent?: string; startedAt: number } | null
  plan: { objective: string; currentTodo: string | null; todos: string[] } | null
  editedFiles: Array<{ path: string; added: number; removed: number; updatedAt?: number }>
  runningTasks: Array<{ id: string; command: string; cwd: string; startedAt: string }>
  locks: ParallelLockView[]
  recentToolCalls: Array<{ name: string; intent?: string; status: string; at: number }>
  snapshotAt: string
}

export interface ParallelFinishInput {
  summary?: string
  files?: Array<{ path: string; note?: string }>
  verification?: string
  conflicts?: string
  remaining?: string
}
