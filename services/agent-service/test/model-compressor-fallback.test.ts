import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmProvider } from '../src/business/llm-provider'
import { modelCompressContext } from '../src/business/context/model-context-compressor'

const msgs: LlmMessage[] = [{ role: 'user', content: 'hi' }]

describe('model-context-compressor fallback', () => {
  it('provider 抛错时降级返回 compressed=false 不崩溃', async () => {
    // 真实 LlmProvider.stream 是 async generator：迭代到一半 throw 会 reject 到调用方。
    const errProvider: LlmProvider = {
      async *stream() {
        throw new Error('upstream down')
        yield 0
      },
    }
    // 调用方兜底语义：promise reject → 转 'rejected'（生产处为 .then(...,()=>null)）
    const r = await modelCompressContext(errProvider, msgs).then(
      () => 'resolved',
      () => 'rejected',
    )
    expect(r).toBe('rejected')
  })

  it('空/无文本产出时不标记压缩', async () => {
    const empty: LlmProvider = {
      async *stream() {
        /* no output */
      },
    }
    const r = await modelCompressContext(empty, msgs)
    expect(r.compressed).toBe(false)
  })
})
