/**
 * One conversation's mutable state.
 *
 * The feed used to hold exactly one of these as module-level variables, which
 * made "the active session" the same thing as "the session the host can talk
 * about". That is wrong in the same way a process-wide `currentUser` is: the
 * desktop can switch the visible conversation while a run is still working, and
 * the web agent has always kept a `Map<sessionId, run>` for exactly this reason.
 *
 * Keeping the state in an object rather than a bag of closures is what lets a
 * run CAPTURE its conversation (`const state = ...`) instead of re-reading
 * "whichever one is active now" after every await. Every field here is per
 * conversation; nothing in this file knows about the kernel, the config file or
 * the event stream.
 */
import type { LlmMessage } from '@waw/llm-compat'
import type { ActionQueue } from '../agent/action-queue.js'
import type { ContextSummary } from '../agent/context-summary.js'
import type { Reasoning, StreamBlock } from '../ui-state/model.js'
import type { PresentRequestWire } from '../plugin/present-contract.js'
import { newSessionId } from '../local/history.js'
import type { ContextStats } from './events.js'

/** A HITL question someone is waiting for. Keyed by the runner's `hitl-<callId>` id. */
export type HitlWaiter = {
  resolve: (answer: string) => void
  reject: (err: Error) => void
  /** The tool call that asked, for `hitl_resolved` (web agent calls it `callId`). */
  callId: string
  prompt: string
  /**
   * A gallery request, when this question is `ui::present`. Carried into the
   * checkpoint so a resumed run re-asks the same pictures, not an empty prompt.
   */
  present?: PresentRequestWire
}

/** A background model summary, owned by the conversation it was started for. */
export type SummaryTask = {
  sessionId: string
  version: number
  recentStart: number
  startedAt: number
  abort: AbortController
  promise: Promise<ContextSummary | null>
  result: ContextSummary | null
  /** The summary request failed; the next run should fall back in place. */
  failed: boolean
}

/**
 * Where the last run stopped, so it can be continued instead of restarted.
 *
 * The web agent keeps this in `WawSessionRun` and exposes three states. The TUI
 * only needs the same three: a run in flight, a run parked on a human answer
 * (the question survives a disconnect so it can be re-asked), and a run that was
 * interrupted. The messages themselves are not copied here — a live session's
 * history is the array the runner was handed, and a cold one is read back from
 * the JSONL file.
 */
export interface RunCheckpoint {
  requestId: string
  status: 'running' | 'awaiting_hitl' | 'interrupted'
  /** The question that was still waiting when the run stopped. */
  hitl?: { id: string; callId: string; prompt: string; present?: PresentRequestWire }
}

export interface SessionState {
  id: string
  startedAt: number
  /**
   * A title the model chose through `session::set_title`.
   *
   * `titleFrom(snap.title)` derives a title from the first user message, which
   * is the fallback. Once the model names the conversation explicitly, every
   * later save must keep that name instead of replacing it on the next turn.
   */
  manualTitle: string | null
  /** The conversation the MODEL sees, for the whole session. */
  history: LlmMessage[]
  /** The accumulated visible transcript (previous runs + this one's blocks). */
  blocks: StreamBlock[]
  /** The run that owns this conversation, if any. One run per session. */
  controller: AbortController | null
  /** Resolves when the run settles; regenerate waits for the old one to stop. */
  done: Promise<void> | null
  /**
   * Where the last run stopped. Cleared by a run that finishes normally, and by
   * regenerate — a regenerated turn is a fresh attempt, not a continuation.
   */
  checkpoint: RunCheckpoint | null
  queue: ActionQueue | null
  /**
   * Pending HITL questions. Scoped to the conversation, so two sessions can ask
   * at once and a reply cannot resolve the wrong one's wait.
   */
  pending: Map<string, HitlWaiter>
  summaryTask: SummaryTask | null
  /** Bumped whenever the history is replaced/spliced outside a run. */
  historyVersion: number
  /** The history currently in force is (partly) a summary. */
  compressed: boolean
  /**
   * Provider-measured tokens ÷ the local estimate when that measurement was
   * taken. Scales later estimates to the endpoint's real tokenizer; 1 until a
   * run reports usage.
   */
  calibration: number
  lastStats: ContextStats | null
  /**
   * Session-scoped defaults for the next run, chosen in the desktop's pickers.
   * `null` means "use whatever the config says"; a run can override them again
   * without mutating either.
   */
  model: string | null
  provider: string | null
  reasoning: Reasoning | null
  /**
   * Why the run in flight was aborted, for the `interrupted` event.
   *
   * Set by the caller that stopped it (a user's cancel, regenerate replacing the
   * turn, process shutdown). Cleared when the next run starts, so a stale reason
   * cannot label a later, unrelated interruption. A cancel never overwrites a
   * reason that was already set for this run — regenerate cancels internally and
   * its own reason is the truthful one.
   */
  abortReason?: 'user_interrupt' | 'client_abort' | 'regenerate' | 'disconnect'
}

export function createSessionState(
  id: string = newSessionId(),
  startedAt: number = Date.now(),
): SessionState {
  return {
    id,
    startedAt,
    manualTitle: null,
    history: [],
    blocks: [],
    controller: null,
    done: null,
    checkpoint: null,
    queue: null,
    pending: new Map(),
    summaryTask: null,
    historyVersion: 0,
    compressed: false,
    calibration: 1,
    lastStats: null,
    model: null,
    provider: null,
    reasoning: null,
  }
}

/**
 * Resolve `id` to a state, creating it on first use.
 *
 * A run is always started for a known conversation; loading is a separate step
 * that fills the state in. Allocating here means a host that sends a `run` with
 * a fresh `sessionId` does not have to call `new-session` first.
 */
export function stateFor(
  states: Map<string, SessionState>,
  id: string,
  startedAt?: number,
): SessionState {
  let state = states.get(id)
  if (!state) {
    state = createSessionState(id, startedAt)
    states.set(id, state)
  }
  return state
}
