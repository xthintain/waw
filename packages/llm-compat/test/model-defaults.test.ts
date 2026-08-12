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
})
