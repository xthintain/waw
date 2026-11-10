/**
 * Suggestions: the single writer behind `ui::suggest`.
 *
 * Same shape as the report service — one place writes the file and one
 * `suggestions` frame tells every connected client — but the lifecycle is the
 * opposite: a report accumulates, a suggestion is replaced by the next turn and
 * cleared when the user answers. That is why `clear` is part of the port: the
 * run starter calls it, so a reload can never resurrect a stale menu.
 */
import type { AgentEvent } from '../feed/events.js'
import { normalizeSuggestOptions, SUGGEST_MIN_OPTIONS, type Suggestion } from './types.js'
import { removeSuggestion, sessionKey, writeSuggestion } from './store.js'

export type SuggestResult = { ok: true; suggestion: Suggestion } | { ok: false; error: string }

export interface SuggestService {
  /** Replace this conversation's options and tell every client. */
  show(
    sessionId: string | undefined,
    input: { prompt?: string; options: unknown },
  ): Promise<SuggestResult>
  /** Drop this conversation's options (the user replied, or the turn is gone). */
  clear(sessionId: string | undefined): Promise<void>
}

export function createSuggestService(
  workspaceRoot: string,
  emit: (event: AgentEvent, sessionId?: string) => void,
): SuggestService {
  return {
    async show(sessionId, input) {
      const key = sessionKey(sessionId)
      const options = normalizeSuggestOptions(input.options)
      if (options.length < SUGGEST_MIN_OPTIONS) {
        return {
          ok: false,
          error: `at least ${SUGGEST_MIN_OPTIONS} distinct options are required`,
        }
      }
      const prompt = String(input.prompt ?? '').trim()
      const suggestion: Suggestion = {
        sessionId: key,
        ...(prompt ? { prompt } : {}),
        options,
        updatedAt: Date.now(),
      }
      try {
        await writeSuggestion(workspaceRoot, suggestion)
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
      emit({ type: 'suggestions', suggestion }, sessionId)
      return { ok: true, suggestion }
    },
    async clear(sessionId) {
      await removeSuggestion(workspaceRoot, sessionId)
      emit({ type: 'suggestions', suggestion: null }, sessionId)
    },
  }
}
