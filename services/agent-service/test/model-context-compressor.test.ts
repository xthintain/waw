// 模型压缩器单测：优先级指标注入、模型产出收集、≤10k 截断、降级。
import { describe, expect, it } from 'vitest'
import type { LlmMessage, LlmProvider, LlmStreamItem } from '../src/business/llm-provider'
import {
  buildCompressionPrompt,
  modelCompressContext,
  COMPRESSION_PRIORITY_GUIDE,
  MAX_COMPRESS_TOKENS,
} from '../src/business/context/model-context-compressor'
import { estimateTokens, SUMMARY_MARKER } from '../src/business/context/context-compressor'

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
    expect(estimateTokens(r.summary)).toBeLessThanOrEqual(MAX_COMPRESS_TOKENS)
    expect(r.summary).toContain('摘要截断')
  })
})

/**
 * 摘要器只保留它看到的东西：prompt 里没有的参数、路径、报错，压缩后不可能还在。
 */
describe('model-context-compressor — 摘要器看到的事实', () => {
  const command = {
    id: 'call-1',
    function: {
      name: 'shell::exec',
      arguments: '{"command":"git checkout -b feature/ctx-quality"}',
    },
  }

  it('工具调用带参数，工具结果保留头尾', () => {
    const prompt = buildCompressionPrompt([
      { role: 'user', content: 'U1 必须用 pnpm' },
      { role: 'assistant', content: '', tool_calls: [command] },
      {
        role: 'tool',
        tool_call_id: 'call-1',
        content: 'head-line\n' + 'x'.repeat(4_000) + '\nRESULT-TAIL: port 8787 in use',
      },
    ])
    expect(prompt).toContain('feature/ctx-quality')
    expect(prompt).toContain('head-line')
    expect(prompt).toContain('RESULT-TAIL: port 8787 in use')
    // 中间省略处明确标出。
    expect(prompt).toContain('省略')
    // 摘要器被告知什么不能丢，且不再被鼓励「能精简就精简」。
    expect(prompt).toContain('必须原样保留')
    expect(prompt).toContain('报错原文')
    expect(prompt).toContain('5%–8%')
    expect(prompt).not.toContain('能精简就精简')
  })

  it('上一轮摘要标注原样保留，并剥掉自己的标记行', () => {
    const carried = '上一轮已经确定的历史结论。'.repeat(80)
    const prompt = buildCompressionPrompt([
      { role: 'user', content: `${SUMMARY_MARKER}\n${carried}` },
      { role: 'user', content: 'U2 新的一轮' },
    ])
    expect(prompt).toContain('上一轮压缩摘要')
    expect(prompt).toContain(carried)
    // 标记行不应出现在待压缩正文里（否则会被摘要器当成普通文本再压一次）。
    expect(prompt).not.toContain(`${SUMMARY_MARKER}${carried}`)
  })

  it('中文摘要按 token 封顶，不再按字符放宽四倍', async () => {
    const huge = '压缩摘要。'.repeat(10_000) // 50k 字符 ≈ 50k tokens
    const p = fakeProvider([{ type: 'text', text: huge }])
    const r = await modelCompressContext(p, [msg('a')])
    expect(estimateTokens(r.summary)).toBeLessThanOrEqual(MAX_COMPRESS_TOKENS)
    expect(r.summary).toContain('摘要截断')
  })
})
