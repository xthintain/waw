/**
 * 模型行的「自动 / 自定义」标记必须和配置页的「恢复自动」用同一份推导，
 * 否则两处会互相打脸。
 */
import { describe, expect, it } from 'vitest'
import { deriveModelConfig, isModelAuto } from './model-auto'
import type { DesktopModel, DesktopProvider } from './types'

const provider = {
  presetId: 'deepseek',
  wireFormat: 'openai_chat',
} as Pick<DesktopProvider, 'presetId' | 'wireFormat'>

function modelFromDefaults(modelId: string, overrides: Partial<DesktopModel> = {}): DesktopModel {
  return {
    id: 'm1',
    providerId: 'p1',
    modelId,
    label: modelId,
    enabled: true,
    ...deriveModelConfig({ modelId }, provider),
    reasoningEffortMap: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('isModelAuto', () => {
  it('treats a freshly derived model as auto', () => {
    expect(isModelAuto(modelFromDefaults('deepseek-chat'), provider)).toBe(true)
  })

  it('turns custom once the context window is overridden', () => {
    const derived = deriveModelConfig({ modelId: 'deepseek-chat' }, provider)
    const model = modelFromDefaults('deepseek-chat', {
      contextTokens: derived.contextTokens + 1,
    })
    expect(isModelAuto(model, provider)).toBe(false)
  })

  it('turns custom once reasoning is overridden', () => {
    const derived = deriveModelConfig({ modelId: 'deepseek-chat' }, provider)
    const model = modelFromDefaults('deepseek-chat', {
      reasoningEnabled: !derived.reasoningEnabled,
    })
    expect(isModelAuto(model, provider)).toBe(false)
  })

  it('counts an effort-map override as custom', () => {
    const model = modelFromDefaults('deepseek-chat', {
      reasoningEffortMap: { medium: 'medium' },
    })
    expect(isModelAuto(model, provider)).toBe(false)
  })

  it('ignores the order of supported efforts', () => {
    const derived = deriveModelConfig({ modelId: 'deepseek-chat' }, provider)
    const model = modelFromDefaults('deepseek-chat', {
      supportedReasoningEfforts: [...derived.supportedReasoningEfforts].reverse(),
    })
    expect(isModelAuto(model, provider)).toBe(true)
  })

  it('gets back to auto when the derived config is re-applied', () => {
    // What the config sheet's 「恢复自动」 does: recompute the advanced fields and
    // keep the identity fields, which must return the row to 「自动」.
    const overridden = modelFromDefaults('deepseek-chat', {
      contextTokens: 999,
      reasoningEnabled: true,
    })
    expect(isModelAuto(overridden, provider)).toBe(false)
    const restored = { ...overridden, ...deriveModelConfig(overridden, provider) }
    expect(isModelAuto(restored, provider)).toBe(true)
  })
})
