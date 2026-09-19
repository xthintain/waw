import { describe, expect, it } from 'vitest'
import { inferModelConfigDefaults } from '../src/model-defaults'

describe('inferModelConfigDefaults', () => {
  it('DeepSeek reasoner 默认 medium 推理', () => {
    const d = inferModelConfigDefaults({ modelId: 'deepseek-reasoner' })
    expect(d.defaultReasoningEffort).toBe('medium')
    expect(d.supportedReasoningEfforts).toContain('high')
  })

  it('Claude 预设支持多档推理', () => {
    const d = inferModelConfigDefaults({
      presetId: 'anthropic',
      modelId: 'claude-sonnet-4',
      wireFormat: 'anthropic_messages',
    })
    expect(d.contextTokens).toBeGreaterThanOrEqual(128000)
    expect(d.supportedReasoningEfforts.length).toBeGreaterThan(1)
  })

  it('DeepSeek Flash 默认 medium 且支持多档', () => {
    const d = inferModelConfigDefaults({
      modelId: 'deepseek-ai/DeepSeek-V4-Flash-0731',
    })
    expect(d.defaultReasoningEffort).toBe('medium')
    expect(d.supportedReasoningEfforts).toContain('high')
  })

  it('sglang / vllm 预设默认 medium', () => {
    expect(
      inferModelConfigDefaults({ presetId: 'sglang', modelId: 'any-model' }).defaultReasoningEffort,
    ).toBe('medium')
    expect(
      inferModelConfigDefaults({ presetId: 'vllm', modelId: 'any-model' }).defaultReasoningEffort,
    ).toBe('medium')
  })

  it('GPT-5.6 含 max；Gemini 不含 xhigh/max', () => {
    expect(inferModelConfigDefaults({ modelId: 'gpt-5.6' }).supportedReasoningEfforts).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
    expect(
      inferModelConfigDefaults({
        presetId: 'gemini',
        modelId: 'gemini-3-pro',
      }).supportedReasoningEfforts,
    ).toEqual(['off', 'low', 'medium', 'high'])
  })

  it('Grok 4.6 含 xhigh', () => {
    expect(inferModelConfigDefaults({ modelId: 'grok-4.6' }).supportedReasoningEfforts).toContain(
      'xhigh',
    )
  })

  it('DeepSeek 支持 max', () => {
    expect(
      inferModelConfigDefaults({ modelId: 'deepseek-ai/DeepSeek-V4-Flash-0731' })
        .supportedReasoningEfforts,
    ).toContain('max')
  })
})
