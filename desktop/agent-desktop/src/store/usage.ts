// 运行用量记账：字符数 → token 估算、生成速率、按会话归属。
import type { AppState, UsageMeter } from '../types'
import { sessionOwnsRun, withUsage } from './state'

/** Gaps longer than this between chunks are treated as tool/idle waits — not counted. */
const GEN_BURST_GAP_MS = 1500

export function resetRunUsage(usage: UsageMeter): UsageMeter {
  return { ...usage, outChars: 0, genActiveMs: 0, lastChunkAt: null }
}

/** Count only active generation bursts; skip tool-wait gaps. */
export function noteOutput(usage: UsageMeter, chars: number, now: number): UsageMeter {
  if (chars <= 0) return usage
  let genActiveMs = usage.genActiveMs
  if (usage.lastChunkAt != null) {
    const gap = now - usage.lastChunkAt
    if (gap > 0 && gap <= GEN_BURST_GAP_MS) genActiveMs += gap
  }
  return {
    ...usage,
    outChars: usage.outChars + chars,
    genActiveMs,
    lastChunkAt: now,
  }
}

/** Output tokens / active generation seconds. */
export function averageTokPerSec(usage: UsageMeter): number | null {
  if (usage.outChars <= 0 || usage.genActiveMs <= 0) return null
  const tokens = Math.ceil(usage.outChars / 4)
  const seconds = Math.max(usage.genActiveMs, 400) / 1000
  return tokens / seconds
}

/**
 * Attribute generated output to the conversation that owns the run. A late
 * event from a previous run must not inflate the conversation on screen.
 */
export function noteStreamOutput(state: AppState, sessionId: string, chars: number): AppState {
  if (!sessionOwnsRun(state, sessionId) || chars <= 0) return state
  return withUsage(state, sessionId, (usage) => noteOutput(usage, chars, Date.now()))
}
