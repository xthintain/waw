// agent/context.ts — char/4 token estimate + over-window compression (no PG/Redis).
import type { LlmMessage } from '@waw/llm-compat'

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

/** Yellow at 60%, red at 85%; compress when used exceeds cap * threshold (default 0.85). */
export function shouldCompact(used: number, cap: number, threshold = 0.85): boolean {
  return used > cap * threshold
}

/** Compress: trim the oldest tool-result message body(s) to a note, keeping the role marker. */
export function compact(messages: LlmMessage[], maxDrop = 3): LlmMessage[] {
  const out: LlmMessage[] = []
  let dropped = 0
  for (const m of messages) {
    if (dropped < maxDrop && m.role === 'tool') {
      out.push({ ...m, content: '[compacted]' })
      dropped++
    } else {
      out.push(m)
    }
  }
  return out
}
