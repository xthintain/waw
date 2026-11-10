/**
 * The end-of-turn choices (`ui::suggest`).
 *
 * Deliberately NOT a HITL question: `misc::ask_human` parks the run until a
 * human answers, which is right when the answer decides what to do next but
 * wrong when the work is already done and the next step is one of a few
 * obvious moves. A suggestion is the model's closing line made clickable — it
 * never waits, the turn ends normally, and a click becomes the user's next
 * message.
 */
import type { HitlOption } from '../agent/types.js'

/** A decision is a small menu, not a list of everything. */
export const SUGGEST_MAX_OPTIONS = 4
/** One option is a statement, not a choice; zero is nothing at all. */
export const SUGGEST_MIN_OPTIONS = 2

export interface Suggestion {
  /** The conversation it was offered in (also the storage file's key). */
  sessionId: string
  /** Optional line above the buttons, e.g. the question they answer. */
  prompt?: string
  options: HitlOption[]
  updatedAt: number
}

/**
 * The model may send strings or `{ label, value?, description? }` objects.
 *
 * Same tolerance as `ask_human`, different cap: a suggestion sits under the
 * last reply and must stay scannable, so more than four is a menu the reader
 * has to study instead of a choice they can take at a glance.
 */
export function normalizeSuggestOptions(raw: unknown): HitlOption[] {
  if (!Array.isArray(raw)) return []
  const out: HitlOption[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= SUGGEST_MAX_OPTIONS) break
    let label = ''
    let value = ''
    let description: string | undefined
    if (typeof item === 'string') {
      label = item.trim()
      value = label
    } else if (item && typeof item === 'object') {
      const row = item as { label?: unknown; value?: unknown; description?: unknown }
      label = typeof row.label === 'string' ? row.label.trim() : ''
      value = typeof row.value === 'string' ? row.value.trim() : ''
      if (!label && value) label = value
      if (!value && label) value = label
      if (typeof row.description === 'string' && row.description.trim()) {
        description = row.description.trim()
      }
    }
    if (!label || !value || seen.has(value)) continue
    seen.add(value)
    out.push({ value, label, ...(description ? { description } : {}) })
  }
  return out
}
