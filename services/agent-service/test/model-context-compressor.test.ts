// 模型压缩器单测：优先级指标注入、模型产出收集、≤10k 截断、降级。
import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import {
  buildCompressionPrompt,
  modelCompressContext,
  COMPRESSION_PRIORITY_GUIDE,
  MAX_COMPRESS_TOKENS,
} from '../src/business/context/model-context-compressor'

function msg(content: string): LlmMessage {
  return { role: 'user', content }
}

function fakeProvider(items: LlmStreamItem[]): LlmProvider {
  return {
    async *stream() {
      for (const i of items) yield i
    },
  }
}

describe('model-context-compressor', () => {
  it('buildCompressionPrompt 注入优先级权重指标', () => {
    const prompt = buildCompressionPrompt([msg('hello'), msg('必须完成 X')])
    expect(prompt).toContain(COMPRESSION_PRIORITY_GUIDE)
    expect(prompt).toContain('用户: hello')
    expect(prompt).toContain('必须完成 X')
  })

  it('收集模型流式文本产出摘要', async () => {
    const p = fakeProvider([{ type: 'text', text: '压缩摘要' }])
    const r = await modelCompressContext(p, [msg('a')])
    expect(r.compressed).toBe(true)
    expect(r.summary).toBe('压缩摘要')
  })

  it('空产出时 compressed=false', async () => {
    const p = fakeProvider([])
    const r = await modelCompressContext(p, [msg('a')])
    expect(r.compressed).toBe(false)
    expect(r.summary).toBe('')
  })

  it('超长产物截断到 ≤10k tokens', async () => {
    const huge = 'x'.repeat(MAX_COMPRESS_TOKENS * 4 * 2)
    const p = fakeProvider([{ type: 'text', text: huge }])
    const r = await modelCompressContext(p, [msg('a')])
    expect(r.summary.length).toBeLessThanOrEqual(MAX_COMPRESS_TOKENS * 4 + 20)
    expect(r.summary).toContain('摘要截断')
  })
})
