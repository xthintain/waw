/**
 * Parallel child sessions, outside the transcript reducer.
 *
 * A child is not a sidebar conversation and never becomes the active session,
 * so its state does not belong in `AppState` (which is keyed by visible chat).
 * Keeping it here also lets the rail, the inline card and the drawer read one
 * snapshot without the reducer learning a second lifecycle.
 *
 * The store is fed by the host's `parallel_*` events; `hydrateParallel` tops it
 * up from `GET /parallel?parentId=` once per parent, so a restarted app still
 * shows the children its main conversation produced.
 */
import type { TuiStreamBlock } from './tui-types'
import type { ParallelTask } from './parallel-types'
import { tuiFetchParallel } from './tui-host-api'

type Snapshot = {
  /** Version counter; components subscribe to this and read the getters. */
  version: number
}

let snapshot: Snapshot = { version: 0 }
const listeners = new Set<() => void>()
const tasks = new Map<string, ParallelTask>()
const byParent = new Map<string, string[]>()
const childBlocks = new Map<string, TuiStreamBlock[]>()
const hydrated = new Set<string>()
const hydrating = new Set<string>()
let selectedChildId: string | null = null

/**
 * Merged cards the reader closed. Kept beside the task (not on it) because it
 * is a view preference: the child stays in the rail and the drawer, only its
 * transcript card disappears. Persisted so a reload does not bring back a card
 * that was already read.
 */
const DISMISSED_KEY = 'waw.desktop.parallel.dismissed-cards'
const MAX_DISMISSED = 200
const dismissedCards = new Set<string>()
let dismissedLoaded = false

function dismissedStorage(): Storage | null {
  // `window` first: Node 22 exposes a `localStorage` global that warns when
  // touched without --localstorage-file, and tests run in the node environment.
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    // Blocked storage throws on property access, not just on read.
    return null
  }
}

function loadDismissed(): void {
  if (dismissedLoaded) return
  dismissedLoaded = true
  const raw = dismissedStorage()?.getItem(DISMISSED_KEY)
  if (!raw) return
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      for (const id of parsed) if (typeof id === 'string') dismissedCards.add(id)
    }
  } catch {
    // A corrupt list must not keep the transcript from rendering.
  }
}

export function isParallelCardDismissed(childId: string): boolean {
  loadDismissed()
  return dismissedCards.has(childId)
}

export function dismissParallelCard(childId: string): void {
  loadDismissed()
  if (dismissedCards.has(childId)) return
  dismissedCards.add(childId)
  // Bounded: an old id never matters again, and the value lives in localStorage.
  const ids = [...dismissedCards].slice(-MAX_DISMISSED)
  dismissedCards.clear()
  for (const id of ids) dismissedCards.add(id)
  try {
    dismissedStorage()?.setItem(DISMISSED_KEY, JSON.stringify(ids))
  } catch {
    // Private mode / full quota: the in-memory set still works this session.
  }
  emit()
}

function emit(): void {
  snapshot = { version: snapshot.version + 1 }
  for (const listener of listeners) listener()
}

function indexTask(task: ParallelTask): void {
  tasks.set(task.id, task)
  const ids = byParent.get(task.parentId) ?? []
  if (!ids.includes(task.id)) {
    byParent.set(task.parentId, [...ids, task.id])
    return
  }
  byParent.set(task.parentId, [...ids])
}

export function subscribeParallel(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function parallelSnapshot(): Snapshot {
  return snapshot
}

export function getParallelTask(childId: string | null | undefined): ParallelTask | null {
  return childId ? (tasks.get(childId) ?? null) : null
}

export function getParallelTasks(parentId: string): ParallelTask[] {
  return (byParent.get(parentId) ?? [])
    .map((id) => tasks.get(id))
    .filter((task): task is ParallelTask => Boolean(task))
    .sort((a, b) => a.createdAt - b.createdAt)
}

/** Every known child, for transient lookups (event routing). */
export function getParallelTaskList(): ParallelTask[] {
  return [...tasks.values()]
}

export function isParallelChild(sessionId: string | undefined): boolean {
  return Boolean(sessionId && tasks.has(sessionId))
}

export function applyParallelTask(task: ParallelTask): void {
  const previous = tasks.get(task.id)
  // A late cold snapshot must not regress a live status.
  if (previous && previous.status !== task.status) {
    const live =
      previous.status === 'running' ||
      previous.status === 'starting' ||
      previous.status === 'waiting_lock' ||
      previous.status === 'awaiting_hitl'
    const coldDone =
      task.status === 'done' || task.status === 'failed' || task.status === 'interrupted'
    if (live && coldDone && !task.mergedAt) return
  }
  indexTask(task)
  emit()
}

export function applyParallelMerged(parentId: string, childId: string): void {
  const task = tasks.get(childId)
  if (task && task.parentId === parentId) {
    indexTask({
      ...task,
      mergedAt: task.mergedAt ?? Date.now(),
      status: task.status === 'running' ? 'done' : task.status,
    })
  }
  emit()
}

export function applyParallelRemoved(childId: string): void {
  const task = tasks.get(childId)
  if (!task) return
  tasks.delete(childId)
  const ids = (byParent.get(task.parentId) ?? []).filter((id) => id !== childId)
  byParent.set(task.parentId, ids)
  childBlocks.delete(childId)
  if (selectedChildId === childId) selectedChildId = null
  emit()
}

/** Mark one child seen locally; the host is told separately by the rail. */
export function markParallelSeen(childId: string): void {
  const task = tasks.get(childId)
  if (!task || task.seen) return
  indexTask({ ...task, seen: true })
  emit()
}

export function applyParallelChildBlock(childId: string, block: TuiStreamBlock): void {
  const list = childBlocks.get(childId) ?? []
  const last = list[list.length - 1]
  // Coalesce text deltas so a long answer does not become one block per token.
  if (last?.kind === 'text' && block.kind === 'text') {
    list[list.length - 1] = { kind: 'text', text: last.text + block.text }
  } else if (last?.kind === 'thinking' && block.kind === 'thinking') {
    list[list.length - 1] = { ...last, text: last.text + block.text }
  } else {
    list.push(block)
  }
  childBlocks.set(childId, list)
  emit()
}

export function getParallelChildBlocks(childId: string): TuiStreamBlock[] {
  return childBlocks.get(childId) ?? []
}

export function setParallelChildBlocks(childId: string, blocks: TuiStreamBlock[]): void {
  childBlocks.set(childId, blocks)
  emit()
}

export function openParallel(childId: string | null): void {
  selectedChildId = childId
  emit()
}

export function getSelectedParallel(): string | null {
  return selectedChildId
}

/**
 * Pull persisted children for a parent once.
 *
 * The host hydrates its own in-memory states from JSONL; this is the client
 * half. Live tasks already in the store win over the same id in the response.
 */
export async function hydrateParallel(parentId: string): Promise<void> {
  if (hydrated.has(parentId) || hydrating.has(parentId)) return
  hydrating.add(parentId)
  try {
    const remote = await tuiFetchParallel(parentId)
    for (const task of remote) {
      if (!tasks.has(task.id)) indexTask(task)
    }
    hydrated.add(parentId)
    emit()
  } finally {
    hydrating.delete(parentId)
  }
}

/** Reset between tests / host reconnects. */
export function resetParallelStore(): void {
  tasks.clear()
  byParent.clear()
  childBlocks.clear()
  hydrated.clear()
  hydrating.clear()
  selectedChildId = null
  dismissedCards.clear()
  dismissedLoaded = false
  snapshot = { version: 0 }
}
