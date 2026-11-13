/**
 * What the wire's own end-of-stream means for the agent loop.
 *
 * The three wire formats say the same thing in three dialects, and each one
 * also says WHY it stopped:
 *
 * - Anthropic: `message_delta.stop_reason` + `message_stop`
 * - OpenAI chat: `finish_reason` + `data: [DONE]`
 * - OpenAI Responses: `response.status` / `response.incomplete` / `response.completed`
 *
 * The runner must not guess from "no tool calls"; a provider that cut the
 * answer at its output budget, or a socket that closed before the terminator,
 * is a different event from the model choosing to end its turn. `wires` turn
 * those signals into one `finish` item; this function turns it into the four
 * decisions a run loop can act on.
 */
import type { LlmStreamFinish } from './types'

export type LlmFinishClass =
  /** The model finished its turn by itself (`end_turn` / `stop` / `completed`). */
  | 'end'
  /** The turn asks for tools the caller already holds. */
  | 'tool_use'
  /** Output budget or context window ran out mid-answer. */
  | 'truncated'
  /** Anthropic `pause_turn`: continue the turn by sending the response back. */
  | 'paused'
  /** The provider refused or filtered the answer. */
  | 'blocked'
  /** The stream closed before its protocol terminator (cut socket, proxy timeout). */
  | 'broken'
  /**
   * A tool call's arguments were still being written when the stream ended.
   *
   * The wires report this as a finish marker rather than an error: the run loop
   * drops the WHOLE round's tool calls (a batch that references a call the model
   * never finished is not safe to run) and asks the model to re-issue them.
   */
  | 'incomplete'

/**
 * `stopReason` the wires put on a finish item whose tool call was cut.
 *
 * A value no provider uses, so it cannot be confused with `max_tokens` or
 * `tool_calls`; the run loops look for it before anything else.
 */
export const INCOMPLETE_TOOL_CALL_REASON = 'incomplete_tool_call'

/** Normalized stop reasons that mean the output budget, not the model, ended the turn. */
const TRUNCATED = new Set([
  'max_tokens',
  'length',
  'max_output_tokens',
  'incomplete',
  'model_context_window_exceeded',
])

/** Anthropic's long-running server-tool pause. */
const PAUSED = new Set(['pause_turn'])

/** The provider refused, or a safety filter cut the answer. */
const BLOCKED = new Set(['refusal', 'content_filter', 'content_filtered', 'safety'])

/** Stop reasons that only make sense when the matching tool calls exist. */
const TOOL_USE = new Set(['tool_use', 'tool_calls', 'function_call'])

/**
 * Classify one finished turn.
 *
 * `sawToolCalls` wins over the stop reason: when a complete tool call reached
 * the caller, executing it is what the model asked for even if the stream was
 * then cut. A provider that claims `tool_use` while no call survived is a
 * broken stream, not an empty turn — retrying is the only way to get the call.
 *
 * A missing `finish` item is treated as `end`: some gateways (and test doubles)
 * simply close the body after the last delta, and looping on that would turn
 * every answer into a retry storm. Only `end: 'eof'` is reported as broken,
 * because the wire parser produces it deliberately.
 */
export function classifyLlmFinish(
  finish: Pick<LlmStreamFinish, 'end' | 'stopReason'> | undefined,
  opts: { sawToolCalls?: boolean } = {},
): LlmFinishClass {
  const reason = finish?.stopReason?.trim().toLowerCase()
  // An incomplete call spoils the round even if other complete calls arrived:
  // the model was still writing arguments when the stream ended.
  if (reason === INCOMPLETE_TOOL_CALL_REASON) return 'incomplete'
  if (opts.sawToolCalls) return 'tool_use'
  if (!finish) return 'end'
  if (finish.end === 'eof') return 'broken'
  if (!reason) return 'end'
  if (TRUNCATED.has(reason)) return 'truncated'
  if (PAUSED.has(reason)) return 'paused'
  if (BLOCKED.has(reason)) return 'blocked'
  if (TOOL_USE.has(reason)) return 'broken'
  return 'end'
}
