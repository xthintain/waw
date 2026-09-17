// agent/context.ts — char/4 token estimate + over-window compression (no PG/Redis).
import type { LlmMessage } from '@waw/llm-compat'
import { fmtCount } from '../lib/format.js'

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function tokenCount(messages: LlmMessage[]): number {
  let total = 0
  for (const m of messages) {
    total += estimateTokens(typeof m.content === 'string' ? m.content : '')
    if (m.role === 'assistant') {
      for (const tc of m.tool_calls ?? []) total += estimateTokens(tc.function.arguments)
    }
  }
  return total
}

/** What a compacted body is replaced with. Exported so callers can tell them apart. */
export const COMPACTED = '[compacted]'

/** Yellow at 60%, red at 85%; compress when used exceeds cap * threshold (default 0.85). */
export function shouldCompact(used: number, cap: number, threshold = 0.85): boolean {
  return used > cap * threshold
}

/** What one compaction pass did, or null when there was nothing to drop. */
export interface CompactReport {
  /** Tool results whose body was replaced in this pass. */
  dropped: number
  before: number
  after: number
}

/**
 * Compact until the context fits, or until there is nothing left to drop.
 *
 * ONE entry point for both callers — the runner's automatic pass before a turn and
 * the user's `/compact` — because two copies of "how much to drop" would drift, and
 * the difference would show up as a context that fits interactively and overflows in
 * a run. Each round makes progress (compacted bodies are skipped), so the loop
 * converges on the number of tool results left rather than on a guess.
 */
export function compactToTarget(
  messages: LlmMessage[],
  cap: number,
  threshold = 0.85,
): CompactReport | null {
  const before = tokenCount(messages)
  if (!shouldCompact(before, cap, threshold)) return null
  const alreadyDone = messages.filter((m) => m.content === COMPACTED).length
  let now = before
  for (let round = 0; round < 20; round++) {
    const comp = compact(messages)
    messages.length = 0
    messages.push(...comp)
    const next = tokenCount(messages)
    if (next >= now) break // nothing left to drop
    now = next
    if (!shouldCompact(now, cap, threshold)) break
  }
  const marked = messages.filter((m) => m.content === COMPACTED).length
  if (now >= before) return null
  return { dropped: marked - alreadyDone, before, after: now }
}

/** The one wording for "the context was compacted", wherever it is reported. */
export function compactNote(r: CompactReport, cap: number): string {
  return `已压缩 ${r.dropped} 条工具结果 · 上下文 ${fmtCount(r.before)} → ${fmtCount(r.after)} tokens（上限 ${fmtCount(cap)}，阈值 85%）`
}

/**
 * Compress: trim the oldest tool-result bodies to a note, keeping the role marker.
 *
 * Already-compacted messages are SKIPPED, which is what makes repeated compaction
 * make progress: taking "the first `maxDrop` tool messages" every time re-marked
 * the same ones, freed nothing, and left the threshold exceeded for the rest of the
 * run. The role marker stays because the wire format pairs each tool result with
 * the call that produced it.
 */
export function compact(messages: LlmMessage[], maxDrop = 3): LlmMessage[] {
  const out: LlmMessage[] = []
  let dropped = 0
  for (const m of messages) {
    if (dropped < maxDrop && m.role === 'tool' && m.content !== COMPACTED) {
      out.push({ ...m, content: COMPACTED })
      dropped++
    } else {
      out.push(m)
    }
  }
  return out
}
