// 运行用量记账：token 估算 / 生成速率 / 按会话归属。
import { GEN_BURST_GAP_MS } from '../lib/gen-timing'
import { tokensForChars } from '../lib/token-estimate'
import type { AppState, UsageMeter } from '../types'
import { sessionOwnsRun, withUsage } from './state'

export function resetRunUsage(usage: UsageMeter): UsageMeter {
  return { ...usage, outChars: 0, outTokens: 0, genActiveMs: 0, lastChunkAt: null }
}

/**
 * Count output from one event.
 *
 * `activeMs` is the generation time the stream buffer measured BETWEEN the
 * deltas it is committing. Streaming content never reaches the reducer per
 * delta (it is buffered for render performance), so timing gaps between commits
 * say nothing about how fast the model wrote: a commit that lands after a tool
 * call carries a multi-second "gap" that is not generation at all. Passing the
 * measured burst time in is what makes tok/s real; gap-based timing stays as
 * the fallback for direct text actions (non-streaming blocks).
 */
export function noteOutput(
  usage: UsageMeter,
  chars: number,
  now: number,
  opts: { tokens?: number; activeMs?: number } = {},
): UsageMeter {
  if (chars <= 0) return usage
  let genActiveMs = usage.genActiveMs
  if (opts.activeMs != null) {
    genActiveMs += Math.max(0, opts.activeMs)
  } else if (usage.lastChunkAt != null) {
    const gap = now - usage.lastChunkAt
    if (gap > 0 && gap <= GEN_BURST_GAP_MS) genActiveMs += gap
  }
  return {
    ...usage,
    outChars: usage.outChars + chars,
    outTokens: usage.outTokens + (opts.tokens ?? tokensForChars(chars)),
    genActiveMs,
    lastChunkAt: now,
  }
}

/**
 * Output tokens / active generation seconds.
 *
 * Output that never streamed (one block for the whole reply) carries no burst
 * time; the 400ms floor keeps the reading finite instead of hiding the meter
 * behind a dash for the rest of the run.
 */
export function liveTokPerSec(
  usage: UsageMeter,
  bufferedTokens = 0,
  bufferedMs = 0,
): number | null {
  const tokens = usage.outTokens + Math.max(0, bufferedTokens)
  if (tokens <= 0) return null
  const ms = Math.max(usage.genActiveMs + Math.max(0, bufferedMs), 400)
  return tokens / (ms / 1000)
}

/** Finished output of the run so far, ignoring deltas still in the buffer. */
export function averageTokPerSec(usage: UsageMeter): number | null {
  return liveTokPerSec(usage)
}

/**
 * Attribute generated output to the conversation that owns the run. A late
 * event from a previous run must not inflate the conversation on screen.
 */
export function noteStreamOutput(
  state: AppState,
  sessionId: string,
  chars: number,
  opts: { tokens?: number; activeMs?: number } = {},
): AppState {
  if (!sessionOwnsRun(state, sessionId) || chars <= 0) return state
  return withUsage(state, sessionId, (usage) => noteOutput(usage, chars, Date.now(), opts))
}
