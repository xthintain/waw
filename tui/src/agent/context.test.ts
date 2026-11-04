import { describe, expect, it } from 'vitest'
import {
  COMPACT_TARGET,
  COMPACTED,
  compact,
  compactToTarget,
  estimateTokens,
  shouldCompact,
  tokenCount,
} from './context.js'
import type { LlmMessage } from '@waw/llm-compat'

describe('context', () => {
  it('estimates tokens at char/4 for latin text', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('')).toBe(0)
  })

  it('charges CJK one token per character instead of a quarter', () => {
    // A tokenizer spends ~1 token per Chinese character; char/4 made a whole
    // Chinese prompt look four times smaller than the request really was.
    expect(estimateTokens('你好世界')).toBe(4)
    expect(estimateTokens('日本語のテキスト')).toBe(8)
    expect(estimateTokens('你好abcd')).toBe(3)
    const mixed: LlmMessage[] = [
      { role: 'user', content: '请压缩这段上下文' },
      { role: 'assistant', content: 'ok' },
    ]
    expect(tokenCount(mixed)).toBe(8 + 1)
  })

  it('compacts when used exceeds the threshold', () => {
    expect(shouldCompact(100, 100)).toBe(true)
    expect(shouldCompact(80, 100)).toBe(false)
    expect(shouldCompact(60, 100, 0.6)).toBe(false)
  })

  it('counts tokens across messages and tool args', () => {
    const msgs: LlmMessage[] = [
      { role: 'user', content: 'hello' },
      {
        role: 'assistant',
        content: 'hi',
        tool_calls: [{ id: 't1', function: { name: 'x', arguments: '{"a":1}' } }],
      },
    ]
    expect(tokenCount(msgs)).toBeGreaterThan(0)
  })

  it('compacts old tool bodies to a note', () => {
    const msgs: LlmMessage[] = [
      { role: 'tool', tool_call_id: 't1', content: 'big output '.repeat(20) },
      { role: 'tool', tool_call_id: 't2', content: 'more' },
      { role: 'user', content: 'next' },
    ]
    const out = compact(msgs, 2)
    expect(out[0]?.content).toBe('[compacted]')
    expect(out[1]?.content).toBe('[compacted]')
    expect(out[2]?.content).toBe('next')
  })

  it('does not stop at the trigger — keeps going to the target', () => {
    // The old bug: trigger === stop (both 0.85) → 85k→84k theatre. Cap 1000,
    // trigger 85% (=850), target 60% (=600). Start just over the trigger with
    // many medium tool bodies; the pass must land at or under 600, not 849.
    const body = 'x'.repeat(200) // ~50 tokens each
    const msgs: LlmMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: 'tool' as const,
      tool_call_id: `t${i}`,
      content: body,
    }))
    const before = tokenCount(msgs)
    expect(before).toBeGreaterThan(850)
    const report = compactToTarget(msgs, 1000, 0.85, 0.6)
    expect(report).not.toBeNull()
    expect(report!.after).toBeLessThanOrEqual(Math.floor(1000 * COMPACT_TARGET))
    expect(report!.before - report!.after).toBeGreaterThan(100) // meaningful headroom
    expect(msgs.filter((m) => m.content === COMPACTED).length).toBe(report!.dropped)
  })

  it('does nothing when under the trigger', () => {
    const msgs: LlmMessage[] = [{ role: 'tool', tool_call_id: 't1', content: 'small' }]
    expect(compactToTarget(msgs, 1000, 0.85, 0.6)).toBeNull()
  })
})
