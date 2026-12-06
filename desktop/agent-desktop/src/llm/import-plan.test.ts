/**
 * 批量导入上游模型：一次写入、默认隐藏、不吞掉唯一可用模型。
 *
 * `importModels` 读模块级 hub，所以在 `localStorage` 桩装好之后再动态 import，
 * 并且每个用例重新加载模块——否则用例之间共享一份 hub，断言会隐式依赖执行顺序。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopLlmHub, DesktopProvider } from './types'

const memory = new Map<string, string>()
let writes = 0
let sequence = 0

vi.stubGlobal('localStorage', {
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => {
    writes += 1
    memory.set(key, String(value))
  },
  removeItem: (key: string) => void memory.delete(key),
  clear: () => memory.clear(),
})
vi.stubGlobal('crypto', { randomUUID: () => `uuid-${(sequence += 1)}` })

let llm: typeof import('./store')

beforeEach(async () => {
  memory.clear()
  writes = 0
  vi.resetModules()
  llm = await import('./store')
})

function baseHub(): { hub: DesktopLlmHub; provider: DesktopProvider } {
  const provider: DesktopProvider = {
    id: 'p1',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    wireFormat: 'openai_chat',
    authStrategy: 'bearer',
    category: 'preset',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  return {
    provider,
    hub: {
      version: 1,
      providers: [provider],
      models: [
        {
          id: 'm-existing',
          providerId: 'p1',
          modelId: 'deepseek-chat',
          label: 'DeepSeek Chat',
          enabled: true,
          capabilities: { chat: true, vision: false, imageGeneration: false },
          contextTokens: 128_000,
          compressThresholdTokens: 108_800,
          maxOutputTokens: 8_192,
          reasoningEnabled: false,
          reasoningDialect: 'auto',
          supportedReasoningEfforts: ['off'],
          defaultReasoningEffort: 'off',
          reasoningEffortMap: {},
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      activeModelId: 'm-existing',
    },
  }
}

describe('planProviderImport', () => {
  it('adds only unknown ids and reports the ones already present', () => {
    const { hub, provider } = baseHub()
    const plan = llm.planProviderImport(hub, provider.id, [
      'deepseek-reasoner',
      'deepseek-chat',
      'deepseek-reasoner',
      '  ',
    ])
    expect(plan.added).toEqual(['deepseek-reasoner'])
    expect(plan.duplicated).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    expect(plan.models.every((model) => model.enabled === false)).toBe(true)
    // 新行排在已有行之后，不抢第 0 号。
    expect(plan.models[0]?.order).toBeGreaterThan(0)
  })

  it('honours an explicit enabled flag', () => {
    const { hub, provider } = baseHub()
    const plan = llm.planProviderImport(hub, provider.id, ['a'], { enabled: true })
    expect(plan.models[0]?.enabled).toBe(true)
  })

  it('returns nothing for an unknown provider', () => {
    const { hub } = baseHub()
    expect(llm.planProviderImport(hub, 'nope', ['a'])).toEqual({
      models: [],
      added: [],
      duplicated: [],
      removed: [],
    })
  })

  it('removes upstream rows the listing no longer has, keeping manual ones', () => {
    const { hub, provider } = baseHub()
    // 手工加的行（别名 / 私有部署）上游本来就没有。
    hub.models.push({
      ...hub.models[0]!,
      id: 'm-manual',
      modelId: 'my-alias',
      origin: 'manual',
      order: 1,
    })
    hub.models[0]!.origin = 'upstream'
    hub.models[0]!.modelId = 'gone-model'
    // 默认模型指向手动那一行：否则「不清理当前默认」这条规则会先命中。
    hub.activeModelId = 'm-manual'
    const plan = llm.planProviderImport(hub, provider.id, ['deepseek-reasoner'])
    expect(plan.removed).toEqual(['m-existing'])
  })

  it('never removes the current default model', () => {
    const { hub, provider } = baseHub()
    hub.models[0]!.origin = 'upstream'
    hub.models[0]!.modelId = 'gone-model'
    hub.activeModelId = 'm-existing'
    expect(llm.planProviderImport(hub, provider.id, ['other']).removed).toEqual([])
  })
})

describe('importModels', () => {
  // Runs first on purpose: the module starts with no default model, which is the
  // state the "enable one import" fallback exists for.
  it('enables the first import when the provider has no usable model', async () => {
    expect(llm.getLlmHub().activeModelId).toBeNull()
    const custom = await llm.installCustom({
      name: 'Custom',
      baseUrl: 'https://example.test/v1',
      wireFormat: 'openai_chat',
      authStrategy: 'bearer',
    })
    const provider = custom.provider
    if (!provider) throw new Error('custom provider was not installed')
    expect(llm.getLlmHub().models.some((item) => item.providerId === provider.id)).toBe(false)
    expect(llm.getLlmHub().activeModelId).toBeNull()

    const imported = await llm.importModels(provider.id, ['first', 'second'])
    expect(imported.added).toEqual(['first', 'second'])
    const models = llm.getLlmHub().models.filter((item) => item.providerId === provider.id)
    const first = models.find((item) => item.modelId === 'first')
    expect(first?.enabled).toBe(true)
    expect(models.find((item) => item.modelId === 'second')?.enabled).toBe(false)
    // The default points at the model that is actually usable, not the hidden one.
    expect(llm.getLlmHub().activeModelId).toBe(first?.id)
  })

  it('writes once and imports hidden beside an enabled model', async () => {
    const installed = await llm.installFromPreset({ presetId: 'deepseek', name: 'seed' })
    const provider = installed.provider
    const seedModelId = installed.model?.modelId
    if (!provider || !seedModelId) throw new Error('seed provider was not installed')
    writes = 0

    const result = await llm.importModels(provider.id, ['m-a', 'm-b', 'm-a'])
    expect(result.ok).toBe(true)
    expect(result.added).toEqual(['m-a', 'm-b'])
    expect(writes).toBe(1)

    const models = llm.getLlmHub().models.filter((item) => item.providerId === provider.id)
    expect(models.find((item) => item.modelId === 'm-a')?.enabled).toBe(false)
    // The model created by the install keeps the conversation usable.
    expect(models.find((item) => item.modelId === seedModelId)?.enabled).toBe(true)
  })

  it('reports everything as duplicated on a second sync', async () => {
    await llm.installFromPreset({ presetId: 'deepseek' })
    const provider = llm.getLlmHub().providers.at(-1)
    if (!provider) throw new Error('provider was not installed')

    await llm.importModels(provider.id, ['sync-once'])
    const again = await llm.importModels(provider.id, ['sync-once'])
    expect(again.added).toEqual([])
    expect(again.duplicated).toEqual(['sync-once'])
  })

  it('drops a model the upstream listing no longer returns', async () => {
    await llm.installFromPreset({ presetId: 'deepseek' })
    const provider = llm.getLlmHub().providers.at(-1)
    if (!provider) throw new Error('provider was not installed')
    await llm.importModels(provider.id, ['keep-me', 'will-vanish'], { enabled: true })

    const second = await llm.importModels(provider.id, ['keep-me'], { enabled: true })
    expect(second.removed).toHaveLength(1)
    const left = llm.getLlmHub().models.filter((item) => item.providerId === provider.id)
    expect(left.some((item) => item.modelId === 'will-vanish')).toBe(false)
    expect(left.some((item) => item.modelId === 'keep-me')).toBe(true)
  })

  it('keeps a hand-added model across a sync', async () => {
    await llm.installFromPreset({ presetId: 'deepseek' })
    const provider = llm.getLlmHub().providers.at(-1)
    if (!provider) throw new Error('provider was not installed')
    await llm.addModel({ providerId: provider.id, modelId: 'my-gateway-alias' })

    await llm.importModels(provider.id, ['upstream-a'])
    const left = llm.getLlmHub().models.filter((item) => item.providerId === provider.id)
    expect(left.some((item) => item.modelId === 'my-gateway-alias')).toBe(true)
  })
})

describe('installFromPreset', () => {
  it('returns the provider it created even when the preset is installed twice', async () => {
    const first = await llm.installFromPreset({ presetId: 'openai-official' })
    const second = await llm.installFromPreset({ presetId: 'openai-official' })
    expect(first.provider?.id).not.toBe(second.provider?.id)
    const hub = llm.getLlmHub()
    expect(hub.providers.some((item) => item.id === first.provider?.id)).toBe(true)
    expect(hub.providers.some((item) => item.id === second.provider?.id)).toBe(true)
  })
})
