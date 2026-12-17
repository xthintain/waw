import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LlmHubService } from '../src/business/llm-hub/llm-hub.service'
import { FileLlmHubRepository } from '../src/business/llm-hub/llm-hub-file-repository'
import type { AgentConfig } from '../src/config/config'

const cfg: AgentConfig = {
  llmProvider: undefined,
  llmApiKey: undefined,
  llmBaseUrl: 'https://api.openai.com/v1',
  llmDefaultModel: 'gpt-4o-mini',
  llmTemperature: 0.2,
  mcpServers: [],
}

/** 迭代异步生成器直到结束/抛错（stream 是 async generator，不迭代不会执行）。 */
async function drain(iterable: AsyncIterable<unknown>): Promise<void> {
  for await (const item of iterable) {
    void item
  }
}

describe('LlmHubService', () => {
  let dir: string
  let hub: LlmHubService

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'llm-hub-'))
    process.env.LLM_HUB_STORE_PATH = join(dir, 'llm-hub.json')
    delete process.env.DATABASE_URL
    // 隔离测试：清掉可能触发 bootstrap 自动种入 OCR provider 的 env
    delete process.env.OCR_API_KEY
    hub = new LlmHubService(cfg)
  })

  afterEach(() => {
    delete process.env.LLM_HUB_STORE_PATH
    delete process.env.OCR_API_KEY
    rmSync(dir, { recursive: true, force: true })
  })

  it('listPresets 返回精选预设', () => {
    const presets = hub.listPresets()
    expect(presets.length).toBeGreaterThan(5)
    expect(presets.some((p) => p.id === 'openrouter')).toBe(true)
  })

  it('from-preset 创建供应商与模型并激活', async () => {
    const { provider, model } = await hub.installFromPreset({
      presetId: 'deepseek-chat',
      apiKey: 'sk-test',
    })
    expect(provider.hasApiKey).toBe(true)
    expect(model.modelId).toContain('deepseek')
    expect(model.active).toBe(true)
    expect(model.contextTokens).toBeGreaterThan(0)
    expect(model.defaultReasoningEffort).toBeDefined()
    const active = await hub.getActiveProfile()
    expect(active?.apiKey).toBe('sk-test')
    expect(active?.model).toContain('deepseek')
  })

  it('同一供应商可添加多个模型且互不影响其他供应商', async () => {
    await hub.installFromPreset({ presetId: 'deepseek-chat', apiKey: 'k1' })
    const openrouter = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k2' })
    const snap = await hub.snapshot()
    const dsProvider = snap.providers.find((p) => p.presetId === 'deepseek-chat')!
    const m2 = await hub.addModel({ providerId: dsProvider.id, modelId: 'deepseek-reasoner' })
    expect(m2.modelId).toBe('deepseek-reasoner')
    await hub.activateModel(openrouter.model.id)
    expect((await hub.getActiveProfile())?.apiKey).toBe('k2')
    await hub.activateModel(m2.id)
    expect((await hub.getActiveProfile())?.model).toBe('deepseek-reasoner')
    expect((await hub.getActiveProfile())?.apiKey).toBe('k1')
  })

  it('删除供应商级联删除其模型', async () => {
    const { provider } = await hub.installFromPreset({
      presetId: 'deepseek-chat',
      apiKey: 'sk-test',
    })
    await hub.removeProvider(provider.id)
    const snap = await hub.snapshot()
    expect(snap.providers).toHaveLength(0)
    expect(snap.models).toHaveLength(0)
    expect(snap.activeModelId).toBeNull()
    expect(await hub.getActiveProfile()).toBeNull()
  })

  it('from-preset 安装 openai_responses 预设', async () => {
    const { provider } = await hub.installFromPreset({
      presetId: 'openai-responses',
      apiKey: 'sk-test',
    })
    expect(provider.wireFormat).toBe('openai_responses')
  })

  it('from-preset DeepSeek 使用 anthropic wire', async () => {
    const { provider } = await hub.installFromPreset({
      presetId: 'deepseek',
      apiKey: 'sk-test',
    })
    expect(provider.wireFormat).toBe('anthropic_messages')
    expect(provider.baseUrl).toContain('/anthropic')
  })

  it('bootstrap 修正已存错误 wire', async () => {
    const now = new Date().toISOString()
    const providerId = 'p-fix'
    const filePath = process.env.LLM_HUB_STORE_PATH!
    const repo = new FileLlmHubRepository(filePath)
    repo.upsertProvider({
      id: providerId,
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiKey: 'sk-test',
      wireFormat: 'openai_chat',
      authStrategy: 'bearer',
      temperature: 0.2,
      createdAt: now,
      updatedAt: now,
    })
    repo.upsertModel({
      id: 'm-fix',
      providerId,
      modelId: 'deepseek-chat',
      contextTokens: 128000,
      compressThresholdTokens: 100000,
      supportedReasoningEfforts: ['off'],
      defaultReasoningEffort: 'off',
      createdAt: now,
      updatedAt: now,
    })
    repo.setActiveModel('m-fix')
    hub['bootstrapped'] = false
    await hub.bootstrap()
    const fixed = (await hub.snapshot()).providers[0]
    expect(fixed?.wireFormat).toBe('anthropic_messages')
  })

  it('updateModel 更新上下文与推理配置', async () => {
    const { model } = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k' })
    const updated = await hub.updateModel(model.id, {
      contextTokens: 64000,
      compressThresholdTokens: 50000,
      defaultReasoningEffort: 'high',
      supportedReasoningEfforts: ['off', 'high'],
    })
    expect(updated.contextTokens).toBe(64000)
    expect(updated.defaultReasoningEffort).toBe('high')
  })

  describe('run 模型解析（禁止静默改投另一个模型）', () => {
    const now = new Date().toISOString()

    function seed(provider: Parameters<FileLlmHubRepository['upsertProvider']>[0]): void {
      const repo = hub.repo as FileLlmHubRepository
      repo.upsertProvider(provider)
    }

    function seedModel(
      model: Parameters<FileLlmHubRepository['upsertModel']>[0],
      active = false,
    ): void {
      const repo = hub.repo as FileLlmHubRepository
      repo.upsertModel(model)
      if (active) repo.setActiveModel(model.id)
    }

    it('显式上游名/标签归一为条目 id；未知显式引用返回 missingRequested', async () => {
      const { provider, model } = await hub.installFromPreset({
        presetId: 'deepseek-chat',
        apiKey: 'k1',
      })
      const extra = await hub.addModel({
        providerId: provider.id,
        modelId: 'deepseek-reasoner',
      })

      expect((await hub.resolveRunModelRef(model.id)).hubModelId).toBe(model.id)
      expect((await hub.resolveRunModelRef(extra.modelId)).hubModelId).toBe(extra.id)
      expect((await hub.resolveRunModelRef('no-such-model')).missingRequested).toBe('no-such-model')
    })

    it('无显式引用时：会话绑定优先；绑定失效回退 active 并标记 stale', async () => {
      const a = await hub.installFromPreset({ presetId: 'deepseek-chat', apiKey: 'k1' })
      const b = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k2' })

      expect((await hub.resolveRunModelRef(undefined, b.model.id)).hubModelId).toBe(b.model.id)

      const stale = await hub.resolveRunModelRef(undefined, 'deleted-model-id')
      expect(stale.staleSessionModel).toBe('deleted-model-id')
      expect(stale.hubModelId).toBe(a.model.id)

      expect((await hub.resolveRunModelRef()).hubModelId).toBe(a.model.id)
    })

    it('stream：显式模型找不到时抛错，绝不回退到 active 模型', async () => {
      // active 模型用不支持的 wire，保证「回退」路径会暴露成另一条错误。
      seed({
        id: 'p-active',
        name: 'Active',
        baseUrl: 'http://127.0.0.1:1/v1',
        wireFormat: 'gemini_native',
        authStrategy: 'bearer',
        temperature: 0.2,
        createdAt: now,
        updatedAt: now,
      })
      seedModel(
        {
          id: 'm-active',
          providerId: 'p-active',
          modelId: 'gemini-active',
          enabled: true,
          capabilities: { chat: true, vision: false, imageGeneration: false },
          contextTokens: 1000,
          compressThresholdTokens: 800,
          maxOutputTokens: 100,
          reasoningEnabled: true,
          reasoningDialect: 'auto',
          supportedReasoningEfforts: ['off'],
          defaultReasoningEffort: 'off',
          createdAt: now,
          updatedAt: now,
        },
        true,
      )

      await expect(
        drain(
          hub.stream([{ role: 'user', content: 'hi' }], new AbortController().signal, undefined, {
            hubModelId: 'missing-model',
          }),
        ),
      ).rejects.toThrow(/LLM model not found: missing-model/)
    })

    it('stream：上游模型名会归一到该条目（而不是 active / stub）', async () => {
      seed({
        id: 'p-name',
        name: 'ByName',
        baseUrl: 'http://127.0.0.1:1/v1',
        wireFormat: 'gemini_native',
        authStrategy: 'bearer',
        temperature: 0.2,
        createdAt: now,
        updatedAt: now,
      })
      seedModel({
        id: 'm-name',
        providerId: 'p-name',
        modelId: 'named-model',
        enabled: true,
        capabilities: { chat: true, vision: false, imageGeneration: false },
        contextTokens: 1000,
        compressThresholdTokens: 800,
        maxOutputTokens: 100,
        reasoningEnabled: true,
        reasoningDialect: 'auto',
        supportedReasoningEfforts: ['off'],
        defaultReasoningEffort: 'off',
        createdAt: now,
        updatedAt: now,
      })

      // 没有 active 模型：若仍按旧逻辑拿 active，会落到 stub 而不报错。
      await expect(
        drain(
          hub.stream([{ role: 'user', content: 'hi' }], new AbortController().signal, undefined, {
            hubModelId: 'named-model',
          }),
        ),
      ).rejects.toThrow(/wire format not supported: gemini_native/)
    })
  })

  it('bootstrap 不覆盖用户已保存的 defaultReasoningEffort（含 flash/自托管）', async () => {
    const now = new Date().toISOString()
    const providerId = 'p-sglang'
    const modelId = 'm-flash'
    const filePath = process.env.LLM_HUB_STORE_PATH!
    const repo = new FileLlmHubRepository(filePath)
    repo.upsertProvider({
      id: providerId,
      name: 'SGLang',
      presetId: 'sglang',
      baseUrl: 'http://192.168.1.1:30000/v1',
      wireFormat: 'openai_chat',
      authStrategy: 'bearer',
      temperature: 0.2,
      createdAt: now,
      updatedAt: now,
    })
    repo.upsertModel({
      id: modelId,
      providerId,
      modelId: 'deepseek-ai/DeepSeek-V4-Flash-0731',
      contextTokens: 1_000_000,
      compressThresholdTokens: 800_000,
      supportedReasoningEfforts: ['off', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'high',
      createdAt: now,
      updatedAt: now,
    })
    repo.setActiveModel(modelId)
    hub['bootstrapped'] = false
    await hub.bootstrap()
    const m = (await hub.snapshot()).models.find((x) => x.id === modelId)
    expect(m?.defaultReasoningEffort).toBe('high')
  })
})

describe('LlmHubService model-level settings passthrough (F25)', () => {
  let dir: string
  let hub: LlmHubService

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'llm-hub-settings-'))
    process.env.LLM_HUB_STORE_PATH = join(dir, 'llm-hub.json')
    delete process.env.DATABASE_URL
    delete process.env.OCR_API_KEY
    hub = new LlmHubService(cfg)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.LLM_HUB_STORE_PATH
    delete process.env.OCR_API_KEY
    rmSync(dir, { recursive: true, force: true })
  })

  it('getProfileForHubModel(Async) passes maxOutputTokens/reasoning fields', async () => {
    const { model } = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k1' })
    await hub.updateModel(model.id, {
      maxOutputTokens: 8192,
      reasoningEnabled: false,
      reasoningDialect: 'openai_chat_deepseek',
      reasoningEffortMap: { high: 'max' },
    })
    const asyncProfile = await hub.getProfileForHubModelAsync(model.id)
    expect(asyncProfile?.maxOutputTokens).toBe(8192)
    expect(asyncProfile?.reasoningEnabled).toBe(false)
    expect(asyncProfile?.reasoningDialect).toBe('openai_chat_deepseek')
    expect(asyncProfile?.reasoningEffortMap).toEqual({ high: 'max' })
    const syncProfile = hub.getProfileForHubModel(model.id)
    expect(syncProfile?.maxOutputTokens).toBe(8192)
    expect(syncProfile?.reasoningEnabled).toBe(false)
    expect(syncProfile?.reasoningDialect).toBe('openai_chat_deepseek')
    expect(syncProfile?.reasoningEffortMap).toEqual({ high: 'max' })
  })

  it('stream sends maxOutputTokens, reasoningDialect and reasoningEffortMap upstream', async () => {
    const { model } = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k1' })
    await hub.updateModel(model.id, {
      maxOutputTokens: 8192,
      reasoningEnabled: true,
      reasoningDialect: 'openai_chat_deepseek',
      reasoningEffortMap: { high: 'max' },
    })
    let captured: Record<string, unknown> | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        captured = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response('data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }),
    )
    await drain(
      hub.stream([{ role: 'user', content: 'hi' }], new AbortController().signal, undefined, {
        hubModelId: model.id,
        reasoningEffort: 'high',
      }),
    )
    expect(captured?.max_tokens).toBe(8192)
    expect(captured?.thinking).toEqual({ type: 'enabled' })
    expect(captured?.reasoning_effort).toBe('max')
  })

  it('stream suppresses reasoning fields when reasoningEnabled=false', async () => {
    const { model } = await hub.installFromPreset({ presetId: 'openrouter', apiKey: 'k1' })
    await hub.updateModel(model.id, {
      reasoningEnabled: false,
      reasoningDialect: 'openai_chat_deepseek',
      reasoningEffortMap: { high: 'max' },
    })
    let captured: Record<string, unknown> | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        captured = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        return new Response('data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }),
    )
    await drain(
      hub.stream([{ role: 'user', content: 'hi' }], new AbortController().signal, undefined, {
        hubModelId: model.id,
        reasoningEffort: 'high',
      }),
    )
    expect(captured).toBeDefined()
    expect(captured).not.toHaveProperty('reasoning_effort')
    expect(captured).not.toHaveProperty('thinking')
    expect(captured).not.toHaveProperty('reasoning')
  })
})
