import type { RunMetaEntry } from '../types'

export const RUN_META_KEY = 'waw:desktop:run-meta'
export const MAX_RUN_META_ENTRIES = 200

function isValidEntry(value: unknown): value is RunMetaEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const { elapsedMs, endedAt } = record
  if (typeof endedAt !== 'number' || !Number.isFinite(endedAt) || endedAt <= 0) return false
  if (
    elapsedMs !== null &&
    (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0)
  ) {
    return false
  }
  return true
}

function normalizeEntries(raw: Record<string, unknown>): Record<string, RunMetaEntry> {
  const out: Record<string, RunMetaEntry> = {}
  for (const [id, value] of Object.entries(raw)) {
    if (!id || !isValidEntry(value)) continue
    out[id] = { elapsedMs: value.elapsedMs, endedAt: value.endedAt }
  }
  return out
}

function trimByRecency(map: Record<string, RunMetaEntry>): Record<string, RunMetaEntry> {
  const entries = Object.entries(map)
  if (entries.length <= MAX_RUN_META_ENTRIES) return map
  entries.sort((a, b) => b[1].endedAt - a[1].endedAt)
  return Object.fromEntries(entries.slice(0, MAX_RUN_META_ENTRIES))
}

export function readRunMetaMap(): Record<string, RunMetaEntry> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(RUN_META_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return trimByRecency(normalizeEntries(parsed as Record<string, unknown>))
  } catch {
    return {}
  }
}

export function writeRunMetaMap(map: Record<string, RunMetaEntry>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const trimmed = trimByRecency(normalizeEntries(map as Record<string, unknown>))
    localStorage.setItem(RUN_META_KEY, JSON.stringify(trimmed))
  } catch {
    // Storage unavailable or quota exceeded: keep the UI functional in memory.
  }
}

export function pruneRunMetaMap(
  map: Record<string, RunMetaEntry>,
  validSessionIds: Iterable<string>,
): Record<string, RunMetaEntry> {
  const valid = new Set(validSessionIds)
  const out: Record<string, RunMetaEntry> = {}
  for (const [id, entry] of Object.entries(map)) {
    if (!valid.has(id) || !isValidEntry(entry)) continue
    out[id] = { elapsedMs: entry.elapsedMs, endedAt: entry.endedAt }
  }
  return out
}
