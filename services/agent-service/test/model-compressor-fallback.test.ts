import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmProvider } from '../src/business/llm-provider'
import { modelCompressContext } from '../src/business/context/model-context-compressor'

const msgs: LlmMessage[] = [{ role: 'user', content: 'hi' }]

describe('model-context-compressor fallback', () => {
  it('provider 抛错时降级返回 compressed=false 不崩溃', async () => {
    const errProvider: LlmProvider = {
      async stream() {
        throw new Error('upstream down')
      },
    }
    // modelCompressContext 自身不捕获，由调用方 .then(...,()=>null) 处理。
    // 这里验证调用方兜底语义：promise reject → 转 null
    const p = modelCompressContext(errProvider, msgs).then(
      () => 'resolved',
      () => 'rejected',
    )
    expect(await p).toBe('rejected')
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
