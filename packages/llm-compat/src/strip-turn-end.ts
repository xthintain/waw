/**
 * Clean-up for conversations recorded under the old self-reported turn-end
 * contract (2026-09 → 2026-11).
 *
 * That contract asked the model to end its turn with
 * `{"$waw":"turn_end",…}` and injected `<waw:protocol>…</waw:protocol>` nudges
 * into the history. Both are gone: turn completion now comes from the wire's
 * own `finish` item. But the nudges are PERSISTED in old sessions, and a model
 * that reads one would happily start writing the retired marker into its
 * answer. Dropping those messages on load is the migration: the system prompt
 * is rebuilt every run, so nothing else from the old contract survives.
 */
import type { LlmMessage } from './types'

/** A user message that is nothing but an old contract nudge. */
const PROTOCOL_NUDGE = /^\s*<waw:protocol>[\s\S]*<\/waw:protocol>\s*$/

/** Remove legacy contract nudges in place; returns how many were dropped. */
export function stripLegacyTurnEndPrompts(messages: LlmMessage[]): number {
  let removed = 0
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (m?.role !== 'user' || typeof m.content !== 'string') continue
    if (!PROTOCOL_NUDGE.test(m.content)) continue
    messages.splice(i, 1)
    removed += 1
  }
  return removed
}
