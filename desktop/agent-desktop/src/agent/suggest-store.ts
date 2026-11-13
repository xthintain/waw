/**
 * The end-of-turn choices, mirrored from the host's `ui::suggest` frames.
 *
 * One slot per conversation. A deliberate difference from the report pane:
 * suggestions are not history — they describe the LAST turn, so a new turn
 * clears them (the host emits null), and a click clears them here at once
 * instead of leaving clicked buttons under the next answer.
 *
 * A reconnect gets the persisted slot through the host's connect snapshot, so
 * reloading the webview does not lose the options the reader was about to pick.
 */
import type { HitlOption } from '@waw/shared-types'
import type { TuiSuggestion } from './tui-types'

const MAX_OPTIONS = 4

const bySession = new Map<string, TuiSuggestion>()
const listeners = new Set<() => void>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getSuggestionsVersion(): number {
  return version
}

export function subscribeSuggestions(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** A frame from an older/newer host shape is dropped, never half-painted. */
function parseOptions(raw: unknown): HitlOption[] {
  if (!Array.isArray(raw)) return []
  const out: HitlOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= MAX_OPTIONS) break
    if (typeof item === 'string') {
      const label = item.trim()
      if (!label || seen.has(label)) continue
      seen.add(label)
      out.push({ label, value: label })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const label = str(row.label)
    const value = str(row.value) ?? label
    if (!label || !value || seen.has(value)) continue
    seen.add(value)
    const description = str(row.description)
    out.push({ label, value, ...(description ? { description } : {}) })
  }
  return out
}

export function parseSuggestion(raw: unknown): TuiSuggestion | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const options = parseOptions(row.options)
  if (options.length < 2) return null
  if (typeof row.updatedAt !== 'number' || !Number.isFinite(row.updatedAt)) return null
  const prompt = str(row.prompt)
  const sessionId = str(row.sessionId)
  return {
    options,
    updatedAt: row.updatedAt,
    ...(prompt ? { prompt } : {}),
    ...(sessionId ? { sessionId } : {}),
  }
}

/**
 * Apply one frame. `sessionId` comes from the event envelope: the host stamps
 * it exactly like every other session-scoped frame, and the body's copy is a
 * fallback for a snapshot row.
 */
export function applySuggestion(sessionId: string | undefined, value: unknown): void {
  if (value === null || value === undefined) {
    if (sessionId && bySession.delete(sessionId)) emit()
    return
  }
  const suggestion = parseSuggestion(value)
  if (!suggestion) return
  const key = sessionId ?? suggestion.sessionId
  if (!key) return
  const existing = bySession.get(key)
  // A snapshot can land after a live frame for the same slot; the host's
  // timestamp decides which is current, not arrival order.
  if (existing && existing.updatedAt > suggestion.updatedAt) return
  bySession.set(key, suggestion)
  emit()
}

/** Drop the slot locally (the click's optimistic half; the host also clears). */
export function clearSuggestion(sessionId: string | undefined): void {
  if (sessionId && bySession.delete(sessionId)) emit()
}

export function suggestionFor(sessionId: string | undefined | null): TuiSuggestion | null {
  if (!sessionId) return null
  return bySession.get(sessionId) ?? null
}

/**
 * Drop every slot (a host restart). The new host's connect snapshot refills
 * only what is still persisted, so whatever it no longer has must not linger.
 */
export function clearAllSuggestions(): void {
  if (bySession.size === 0) return
  bySession.clear()
  emit()
}

/** Tests only. */
export function resetSuggestions(): void {
  bySession.clear()
  listeners.clear()
  version = 0
}
