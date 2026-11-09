/**
 * Per-conversation model bindings.
 *
 * The hub's `activeModelId` is a runtime pointer — the host runs one model at a
 * time. It is NOT the user's intent for each conversation: picking a model in
 * one session used to rewrite the pointer for every session. This map is the
 * intent, keyed by session id and persisted beside the hub in localStorage.
 *
 * `null`/absent = follow the global pointer. Keeping that distinction lets old
 * sessions (and new ones before the user picks anything) inherit the current
 * selection instead of freezing on a stale model.
 *
 * The host's `meta.sqlite` is the durable copy; localStorage is only the cache
 * for the browser-only workflow (see `lib/host-state.ts`).
 */
import { readHostState, writeHostState } from '../lib/host-state'

const STORAGE_KEY = 'waw:desktop:session-models'

type ModelMap = Record<string, string>

let cache: ModelMap | null = null

function read(): ModelMap {
  if (cache) return cache
  try {
    if (typeof localStorage === 'undefined') return (cache = {})
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return (cache = {})
    const map: ModelMap = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) map[id] = value
    }
    return (cache = map)
  } catch {
    return (cache = {})
  }
}

function normalize(raw: unknown): ModelMap {
  const map: ModelMap = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return map
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) map[id] = value
  }
  return map
}

/**
 * Adopt the host's per-session bindings (and push this browser's on first run
 * after the migration — the host has no copy yet).
 */
export async function hydrateSessionModelsFromHost(): Promise<void> {
  const fromHost = await readHostState<ModelMap>(STORAGE_KEY)
  if (fromHost && typeof fromHost === 'object' && !Array.isArray(fromHost)) {
    cache = normalize(fromHost)
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(cache))
      }
    } catch {
      /* the host is now the durable copy */
    }
    return
  }
  const current = read()
  if (Object.keys(current).length > 0) void writeHostState(STORAGE_KEY, current)
}

function write(map: ModelMap): void {
  cache = map
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(map))
    }
  } catch {
    // Storage unavailable: the in-memory map still keeps this session consistent.
  }
  void writeHostState(STORAGE_KEY, map)
}

export function getSessionModel(sessionId: string): string | null {
  return read()[sessionId] ?? null
}

export function setSessionModel(sessionId: string, modelId: string | null): void {
  const map = { ...read() }
  if (modelId) map[sessionId] = modelId
  else delete map[sessionId]
  write(map)
}

export function forgetSessionModel(sessionId: string): void {
  if (!(sessionId in read())) return
  const map = { ...read() }
  delete map[sessionId]
  write(map)
}

/** Keep the binding when the host rebases a fresh id onto its assigned id. */
export function rebaseSessionModel(fromId: string, toId: string): void {
  if (fromId === toId) return
  const map = { ...read() }
  const value = map[fromId]
  if (!value) return
  delete map[fromId]
  map[toId] = value
  write(map)
}

/** Drop entries whose conversation no longer exists. */
export function pruneSessionModels(keepIds: Iterable<string>): void {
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
export function resetSessionModelCache(): void {
  cache = null
}
