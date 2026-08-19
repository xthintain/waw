import { describe, expect, it } from 'vitest'
import { applySamplingToBody, THINKING_TEMPERATURE, THINKING_TOP_P } from '../src/sampling'

describe('applySamplingToBody', () => {
  const chat = { wireFormat: 'openai_chat' as const, presetId: 'vllm', model: 'm' }

  it('effort 未指定不改 body', () => {
    const body: Record<string, unknown> = { model: 'm' }
    applySamplingToBody(chat, body, {})
    expect(body).toEqual({ model: 'm' })
  })

  it('thinking 开：temperature=1 + top_p=0.95', () => {
    const body: Record<string, unknown> = {}
    applySamplingToBody(chat, body, { effort: 'medium', temperature: 0 })
    expect(body.temperature).toBe(THINKING_TEMPERATURE)
    expect(body.top_p).toBe(THINKING_TOP_P)
  })

  it('thinking 关：clamp 到 0–0.2 且不写下 top_p', () => {
    const body: Record<string, unknown> = { top_p: 0.9 }
    applySamplingToBody(chat, body, { effort: 'off', temperature: 0.7 })
    expect(body.temperature).toBe(0.2)
    expect(body).not.toHaveProperty('top_p')
  })

  it('thinking 关：显式 0 保留', () => {
    const body: Record<string, unknown> = {}
    applySamplingToBody(chat, body, { effort: 'off', temperature: 0 })
    expect(body.temperature).toBe(0)
  })

  it('Claude thinking 开：删除 temperature / top_p', () => {
    const body: Record<string, unknown> = { temperature: 0.2, top_p: 0.9 }
    applySamplingToBody(
      { wireFormat: 'anthropic_messages', presetId: 'anthropic', model: 'claude-sonnet-4' },
      body,
      { effort: 'high', temperature: 0.2 },
    )
    expect(body).not.toHaveProperty('temperature')
    expect(body).not.toHaveProperty('top_p')
  })
})
