import { describe, expect, it } from 'vitest'
import { buildOpenAiChatRequestBody } from '../src/wire/openai-chat'

describe('buildOpenAiChatRequestBody', () => {
  const base = {
    model: 'Qwen/Qwen3-32B',
    temperature: 0.2,
    messages: [{ role: 'user' as const, content: 'hi' }],
  }

  it('所有供应商都不写入 temperature（用官方/上游默认）', () => {
    for (const presetId of ['openai', 'sglang', 'vllm', 'deepseek', undefined]) {
      const body = buildOpenAiChatRequestBody({
        ...base,
        presetId,
        baseUrl: 'https://example.com/v1',
      })
      expect(body, `presetId=${presetId}`).not.toHaveProperty('temperature')
      expect(body.model).toBe(base.model)
      expect(body.stream).toBe(true)
    }
  })
})
