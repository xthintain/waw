import { describe, expect, it, beforeEach, afterEach } from 'vitest'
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

describe('LlmHubService', () => {
  let dir: string
  let hub: LlmHubService

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'llm-hub-'))
    process.env.LLM_HUB_STORE_PATH = join(dir, 'llm-hub.json')
    delete process.env.DATABASE_URL
    hub = new LlmHubService(cfg)
  })

  afterEach(() => {
    delete process.env.LLM_HUB_STORE_PATH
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
    expect(provider.dsmlCompat).toBe(false)
    expect(model.modelId).toContain('deepseek')
    expect(model.active).toBe(true)
    expect(model.contextTokens).toBeGreaterThan(0)
    expect(model.defaultReasoningEffort).toBeDefined()
    const active = await hub.getActiveProfile()
    expect(active?.apiKey).toBe('sk-test')
    expect(active?.model).toContain('deepseek')
    expect(active?.dsmlCompat).toBe(false)
  })

  it('dsmlCompat 可在安装与更新时开关，并进入 active profile', async () => {
    const { provider } = await hub.installFromPreset({
      presetId: 'deepseek-chat',
      apiKey: 'sk-test',
      dsmlCompat: true,
    })
    expect(provider.dsmlCompat).toBe(true)
    expect((await hub.getActiveProfile())?.dsmlCompat).toBe(true)
    const updated = await hub.updateProvider(provider.id, { dsmlCompat: false })
    expect(updated.dsmlCompat).toBe(false)
    expect((await hub.getActiveProfile())?.dsmlCompat).toBe(false)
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
