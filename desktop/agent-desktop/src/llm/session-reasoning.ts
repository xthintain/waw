/**
 * Per-conversation reasoning effort.
 *
 * The host holds ONE effort counter for the whole process (`POST /reasoning`),
 * exactly like it holds one active model. That runtime value is not the user's
 * intent per conversation: raising the effort in one chat used to rewrite it for
 * every chat, including ones the user had deliberately left on a cheaper tier.
 *
 * This map is the intent, keyed by session id and persisted beside the model
 * bindings in localStorage. `null`/absent = follow the app-wide default, so old
 * sessions (and new ones before anything is picked) inherit the current setting
 * instead of freezing on a stale value.
 */
import { isReasoningEffort } from './reasoning'
import type { ReasoningEffort } from './types'

const STORAGE_KEY = 'waw:desktop:session-reasoning'

type EffortMap = Record<string, ReasoningEffort>

let cache: EffortMap | null = null

function read(): EffortMap {
  if (cache) return cache
  try {
    if (typeof localStorage === 'undefined') return (cache = {})
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return (cache = {})
    const map: EffortMap = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isReasoningEffort(value as string))
        map[id] = (value as string).toLowerCase() as ReasoningEffort
    }
    return (cache = map)
  } catch {
    return (cache = {})
  }
}

function write(map: EffortMap): void {
  cache = map
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
    }
  } catch {
    // Storage unavailable: the in-memory map still keeps this session consistent.
  }
}

export function getSessionReasoning(sessionId: string): ReasoningEffort | null {
  return read()[sessionId] ?? null
}

export function setSessionReasoning(sessionId: string, effort: ReasoningEffort | null): void {
  const map = { ...read() }
  if (effort) map[sessionId] = effort
  else delete map[sessionId]
  write(map)
}

export function forgetSessionReasoning(sessionId: string): void {
  if (!(sessionId in read())) return
  const map = { ...read() }
  delete map[sessionId]
  write(map)
}

/** Keep the binding when the host rebases a fresh id onto its assigned id. */
export function rebaseSessionReasoning(fromId: string, toId: string): void {
  if (fromId === toId) return
  const map = { ...read() }
  const value = map[fromId]
  if (!value) return
  delete map[fromId]
  map[toId] = value
  write(map)
}

/** Drop entries whose conversation no longer exists. */
export function pruneSessionReasoning(keepIds: Iterable<string>): void {
  const keep = new Set(keepIds)
  const map = read()
  let changed = false
  for (const id of Object.keys(map)) {
    if (keep.has(id)) continue
    delete map[id]
    changed = true
  }
  if (changed) write(map)
}

/** Test seam: drop the memoized copy so localStorage is re-read. */
export function resetSessionReasoningCache(): void {
  cache = null
}
