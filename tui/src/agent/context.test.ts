import { describe, expect, it } from 'vitest'
import { estimateTokens, shouldCompact, compact, tokenCount } from './context.js'
import type { LlmMessage } from '@waw/llm-compat'

describe('context', () => {
  it('estimates tokens at char/4', () => {
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcdefgh')).toBe(2)
    expect(estimateTokens('')).toBe(0)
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
})
