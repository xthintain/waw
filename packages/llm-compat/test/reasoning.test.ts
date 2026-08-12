import { describe, expect, it } from 'vitest'
import {
  applyReasoningDialect,
  applyReasoningToBody,
  inferReasoningDialect,
  mapDeepSeekEffort,
  REASONING_PARAM_MATRIX,
} from '../src/reasoning'

describe('inferReasoningDialect', () => {
  it('openai_chat 默认为官方方言', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.openai.com/v1',
        model: 'o3-mini',
      }),
    ).toBe('openai_chat')
  })

  it('deepseek host/model → openai_chat_deepseek', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
      }),
    ).toBe('openai_chat_deepseek')
    expect(
      inferReasoningDialect({
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.siliconflow.cn/v1',
        model: 'deepseek-ai/DeepSeek-V3',
      }),
    ).toBe('openai_chat_deepseek')
  })

  it('anthropic deepseek vs claude', () => {
    expect(
      inferReasoningDialect({
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
      }),
    ).toBe('anthropic_deepseek')
    expect(
      inferReasoningDialect({
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude-sonnet-4',
      }),
    ).toBe('anthropic_claude')
  })

  it('responses / gemini', () => {
    expect(inferReasoningDialect({ wireFormat: 'openai_responses' })).toBe('openai_responses')
    expect(inferReasoningDialect({ wireFormat: 'gemini_native' })).toBe('gemini_native')
  })
})

describe('applyReasoningToBody dialects', () => {
  it('openai_chat：仅 reasoning_effort，不写 thinking', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.openai.com/v1', model: 'o3-mini' },
      body,
      'high',
    )
    expect(body).toEqual({ reasoning_effort: 'high' })
  })

  it('openai_chat_deepseek：thinking + reasoning_effort 映射', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      {
        wireFormat: 'openai_chat',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-v4-flash',
      },
      body,
      'medium',
    )
    expect(body.thinking).toEqual({ type: 'enabled' })
    expect(body.reasoning_effort).toBe('high')
  })

  it('openai_chat_deepseek off → thinking.disabled', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody(
      { wireFormat: 'openai_chat', baseUrl: 'https://api.deepseek.com' },
      body,
      'off',
    )
    expect(body.thinking).toEqual({ type: 'disabled' })
  })

  it('openai_responses：summary=auto', () => {
    const body: Record<string, unknown> = {}
    applyReasoningToBody('openai_responses', body, 'medium')
    expect(body.reasoning).toEqual({ effort: 'medium', summary: 'auto' })
  })

  it('anthropic_claude：budget_tokens 并删除 temperature', () => {
    const body: Record<string, unknown> = { temperature: 0.2 }
    applyReasoningToBody(
      { wireFormat: 'anthropic_messages', baseUrl: 'https://api.anthropic.com' },
      body,
      'medium',
    )
    expect(body.thinking).toEqual({ type: 'enabled', budget_tokens: 8192 })
    expect(body.temperature).toBeUndefined()
    expect(body.output_config).toBeUndefined()
  })

  it('anthropic_deepseek：output_config.effort + thinking', () => {
    const body: Record<string, unknown> = { temperature: 0.2 }
    applyReasoningToBody(
      {
        wireFormat: 'anthropic_messages',
        baseUrl: 'https://api.deepseek.com/anthropic',
        model: 'deepseek-v4-flash',
      },
      body,
      'medium',
    )
    expect(body.thinking).toMatchObject({ type: 'enabled' })
    expect(body.output_config).toEqual({ effort: 'high' })
  })

  it('gemini_native：thinkingConfig', () => {
    const body: Record<string, unknown> = {}
    applyReasoningDialect('gemini_native', body, 'high')
    expect(body.generationConfig).toEqual({
      thinkingConfig: {
        includeThoughts: true,
        thinkingLevel: 'high',
        thinkingBudget: 32768,
      },
    })
  })

  it('undefined effort 不修改 body', () => {
    const body: Record<string, unknown> = { a: 1 }
    applyReasoningToBody('openai_chat', body, undefined)
    expect(body).toEqual({ a: 1 })
  })

  it('mapDeepSeekEffort', () => {
    expect(mapDeepSeekEffort('off')).toBeNull()
    expect(mapDeepSeekEffort('low')).toBe('low')
    expect(mapDeepSeekEffort('medium')).toBe('high')
    expect(mapDeepSeekEffort('high')).toBe('max')
  })

  it('矩阵覆盖全部方言', () => {
    expect(Object.keys(REASONING_PARAM_MATRIX).length).toBeGreaterThanOrEqual(6)
  })
})
