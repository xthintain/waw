import { describe, expect, it } from 'vitest'
import {
  compressContextIfNeeded,
  estimateMessageTokens,
} from '../src/business/context/context-compressor'
import type { LlmMessage } from '../src/business/llm-provider'

describe('context-compressor', () => {
  it('estimateMessageTokens 估算字符/token', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: 'a'.repeat(400) }]
    expect(estimateMessageTokens(msgs)).toBe(100)
  })

  it('未超阈值不压缩', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: 'hello' }]
    const r = compressContextIfNeeded(msgs, {
      thresholdTokens: 1000,
      contextLimitTokens: 8000,
    })
    expect(r.compressed).toBe(false)
    expect(r.messages).toHaveLength(1)
  })

  it('超阈值压缩为摘要 + 最近消息', () => {
    const msgs: LlmMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: 'user' as const,
      content: `message ${i} `.repeat(200),
    }))
    const before = estimateMessageTokens(msgs)
    expect(before).toBeGreaterThan(500)
    const r = compressContextIfNeeded(msgs, {
      thresholdTokens: 500,
      contextLimitTokens: 128000,
      keepRecentMessages: 4,
    })
    expect(r.compressed).toBe(true)
    expect(r.messages.length).toBeLessThan(msgs.length)
    expect(r.estimatedTokensAfter).toBeLessThan(before)
    expect(r.messages[0]?.role).toBe('user')
    expect(r.messages[0]?.content).toContain('上下文自动压缩')
  })
})
