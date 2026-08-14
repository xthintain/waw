// LlmHubService：供应商与模型分表，PostgreSQL 持久化（JSON 仅测试/迁移）。
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { Injectable, Optional } from '@nestjs/common'
import {
  LLM_PROVIDER_PRESETS,
  getPresetById,
  inferAuthStrategy,
  inferModelConfigDefaults,
  inferWireFormatFromBaseUrl,
  maskApiKey,
  profileHasKey,
  streamWithProfile,
  wireFormatSupported,
  type LlmProviderProfile,
} from '@waw/llm-compat'
import type {
  AddLlmModelRequest,
  InstallLlmFromPresetRequest,
  InstallLlmFromPresetResult,
  InstallLlmProviderRequest,
  LlmHubSnapshot,
  LlmModelEntry,
  LlmProviderEntry,
  LlmProviderPresetDto,
  LlmReasoningEffort,
  UpdateLlmModelRequest,
  UpdateLlmProviderRequest,
} from '@waw/shared-types'
import type { AgentConfig } from '../../config/config'
import { rootLogger } from '../../shared/logger'
import type { PrismaService } from '../../db/prisma.service'
import { FileLlmHubRepository } from './llm-hub-file-repository'
import { PrismaLlmHubRepository } from './llm-hub-prisma-repository'
import type {
  LlmHubData,
  LlmHubRepository,
  StoredLlmModel,
  StoredLlmProvider,
} from './llm-hub-repository'
import type { LlmMessage, LlmProvider } from '../llm-provider'
import type { OpenAiTool } from '../tools/tool-registry'
import { StubLlm } from '../stub-llm'

const log = rootLogger.child({ module: 'llm-hub' })

function normalizeStoredProvider(stored: StoredLlmProvider): StoredLlmProvider {
  const wireFormat = inferWireFormatFromBaseUrl(stored.baseUrl, stored.wireFormat)
  const authStrategy = inferAuthStrategy({ wireFormat, baseUrl: stored.baseUrl })
  if (wireFormat === stored.wireFormat && authStrategy === stored.authStrategy) {
    return stored
  }
  log.info(
    { id: stored.id, name: stored.name, from: stored.wireFormat, to: wireFormat },
    'normalized provider wire format',
  )
  return {
    ...stored,
    wireFormat,
    authStrategy,
    updatedAt: new Date().toISOString(),
  }
}

function modelDefaults(
  provider: StoredLlmProvider,
  modelId: string,
  overrides?: Partial<
    Pick<
      StoredLlmModel,
      | 'contextTokens'
      | 'compressThresholdTokens'
      | 'supportedReasoningEfforts'
      | 'defaultReasoningEffort'
    >
  >,
): Pick<
  StoredLlmModel,
  | 'contextTokens'
  | 'compressThresholdTokens'
  | 'supportedReasoningEfforts'
  | 'defaultReasoningEffort'
> {
  const d = inferModelConfigDefaults({
    presetId: provider.presetId,
    modelId,
    wireFormat: provider.wireFormat,
  })
  return {
    contextTokens: overrides?.contextTokens ?? d.contextTokens,
    compressThresholdTokens: overrides?.compressThresholdTokens ?? d.compressThresholdTokens,
    supportedReasoningEfforts: overrides?.supportedReasoningEfforts ?? d.supportedReasoningEfforts,
    defaultReasoningEffort: overrides?.defaultReasoningEffort ?? d.defaultReasoningEffort,
  }
}

async function resolve<T>(v: T | Promise<T>): Promise<T> {
  return v
}

@Injectable()
export class LlmHubService implements LlmProvider {
  private readonly repo: LlmHubRepository
  private readonly stub = new StubLlm()
  private bootstrapped = false

  constructor(
    private readonly agentCfg: AgentConfig,
    @Optional() prisma?: PrismaService,
  ) {
    const legacyPath = process.env.LLM_HUB_STORE_PATH ?? 'data/llm-hub.json'
    if (process.env.LLM_HUB_STORE_PATH || !process.env.DATABASE_URL) {
      this.repo = new FileLlmHubRepository(legacyPath)
    } else if (prisma) {
      this.repo = new PrismaLlmHubRepository(prisma)
    } else {
      this.repo = new FileLlmHubRepository(legacyPath)
    }
  }

  async bootstrap(): Promise<void> {
    if (this.bootstrapped) return
    this.bootstrapped = true

    const legacyPath = process.env.LLM_HUB_STORE_PATH ?? 'data/llm-hub.json'
    if (this.repo instanceof PrismaLlmHubRepository && existsSync(legacyPath)) {
      const fileRepo = new FileLlmHubRepository(legacyPath)
      const legacy = fileRepo.load()
      const current = await this.repo.load()
      if (current.providers.length === 0 && legacy.providers.length > 0) {
        await this.repo.importFromLegacy!(legacy)
        log.info('migrated llm-hub.json → postgres')
      }
    }

    const data = await resolve(this.repo.load())
    const providerMap = new Map(data.providers.map((p) => [p.id, p]))
    for (const p of data.providers) {
      const fixed = normalizeStoredProvider(p)
      if (fixed !== p) await resolve(this.repo.upsertProvider(fixed))
    }
    for (const m of data.models) {
      const provider = providerMap.get(m.providerId)
      if (!provider) continue
      const needsDefaults =
        m.contextTokens == null ||
        m.compressThresholdTokens == null ||
        !m.supportedReasoningEfforts?.length ||
        m.defaultReasoningEffort == null
      if (!needsDefaults) continue
      const cfg = modelDefaults(provider, m.modelId, {
        contextTokens: m.contextTokens,
        compressThresholdTokens: m.compressThresholdTokens,
        supportedReasoningEfforts: m.supportedReasoningEfforts,
        defaultReasoningEffort: m.defaultReasoningEffort,
      })
      const fixed: StoredLlmModel = { ...m, ...cfg, updatedAt: new Date().toISOString() }
      await resolve(this.repo.upsertModel(fixed))
      log.info({ id: m.id, modelId: m.modelId }, 'backfilled model config defaults')
    }

    if (data.providers.length === 0 && this.agentCfg.llmApiKey) {
      const now = new Date().toISOString()
      const providerId = randomUUID()
      const hubModelId = randomUUID()
      const provider: StoredLlmProvider = {
        id: providerId,
        name: 'Environment',
        baseUrl: this.agentCfg.llmBaseUrl ?? 'https://api.openai.com/v1',
        apiKey: this.agentCfg.llmApiKey,
        wireFormat: 'openai_chat',
        authStrategy: 'bearer',
        temperature: this.agentCfg.llmTemperature,
        category: 'env',
        createdAt: now,
        updatedAt: now,
      }
      const cfg = modelDefaults(provider, this.agentCfg.llmDefaultModel)
      const model: StoredLlmModel = {
        id: hubModelId,
        providerId,
        modelId: this.agentCfg.llmDefaultModel,
        ...cfg,
        createdAt: now,
        updatedAt: now,
      }
      await resolve(this.repo.upsertProvider(provider))
      await resolve(this.repo.upsertModel(model))
      if (!(await resolve(this.repo.getActiveModelId()))) {
        await resolve(this.repo.setActiveModel(hubModelId))
      }
      log.info({ providerId, model: model.modelId }, 'seeded env LLM provider')
    }
  }

  listPresets(): LlmProviderPresetDto[] {
    return LLM_PROVIDER_PRESETS.map(
      ({
        id,
        name,
        websiteUrl,
        apiKeyUrl,
        category,
        baseUrl,
        defaultModel,
        wireFormat,
        authStrategy,
        modelsUrl,
        isOfficial,
        icon,
        iconColor,
      }) => ({
        id,
        name,
        websiteUrl,
        apiKeyUrl,
        category,
        baseUrl,
        defaultModel,
        wireFormat,
        authStrategy,
        modelsUrl,
        isOfficial,
        icon,
        iconColor,
      }),
    )
  }

  async snapshot(): Promise<LlmHubSnapshot> {
    await this.bootstrap()
    const data = await resolve(this.repo.load())
    const activeModelId = data.activeModelId
    return {
      providers: data.providers.map((p) => this.toProviderEntry(p)),
      models: this.modelEntries(data, activeModelId),
      activeModelId,
    }
  }

  /** 同步快照（Controller 兼容） */
  snapshotSync(): LlmHubSnapshot {
    void this.bootstrap()
    const data = this.repo.load()
    if (data instanceof Promise) {
      throw new Error('snapshotSync unavailable with async repository')
    }
    const activeModelId = data.activeModelId
    return {
      providers: data.providers.map((p) => this.toProviderEntry(p)),
      models: this.modelEntries(data, activeModelId),
      activeModelId,
    }
  }

  async installFromPreset(body: InstallLlmFromPresetRequest): Promise<InstallLlmFromPresetResult> {
    await this.bootstrap()
    const preset = getPresetById(body.presetId)
    if (!preset) throw new Error(`preset not found: ${body.presetId}`)
    if (!wireFormatSupported(preset.wireFormat)) {
      throw new Error(`wire format not supported yet: ${preset.wireFormat}`)
    }
    const now = new Date().toISOString()
    const providerId = randomUUID()
    const storedProvider: StoredLlmProvider = {
      id: providerId,
      name: body.name?.trim() || preset.name,
      presetId: preset.id,
      baseUrl: preset.baseUrl,
      apiKey: body.apiKey?.trim() || undefined,
      wireFormat: preset.wireFormat,
      authStrategy: preset.authStrategy,
      temperature: body.temperature ?? 0.2,
      websiteUrl: preset.websiteUrl,
      category: preset.category,
      createdAt: now,
      updatedAt: now,
    }
    const upstreamModel = body.modelId?.trim() || preset.defaultModel
    const cfg = modelDefaults(storedProvider, upstreamModel)
    const storedModel: StoredLlmModel = {
      id: randomUUID(),
      providerId,
      modelId: upstreamModel,
      ...cfg,
      createdAt: now,
      updatedAt: now,
    }
    await resolve(this.repo.upsertProvider(storedProvider))
    await resolve(this.repo.upsertModel(storedModel))
    const active = await resolve(this.repo.getActiveModelId())
    if (!active) await resolve(this.repo.setActiveModel(storedModel.id))
    return {
      provider: this.toProviderEntry(storedProvider),
      model: this.toModelEntry(storedModel, !active || active === storedModel.id, storedProvider),
    }
  }

  async installCustom(body: InstallLlmProviderRequest): Promise<LlmProviderEntry> {
    await this.bootstrap()
    const wireFormat = body.wireFormat ?? 'openai_chat'
    if (!wireFormatSupported(wireFormat)) {
      throw new Error(`wire format not supported yet: ${wireFormat}`)
    }
    const now = new Date().toISOString()
    const providerId = randomUUID()
    const stored: StoredLlmProvider = {
      id: providerId,
      name: body.name.trim(),
      baseUrl: body.baseUrl.trim(),
      apiKey: body.apiKey?.trim() || undefined,
      wireFormat,
      authStrategy: body.authStrategy ?? 'bearer',
      temperature: body.temperature ?? 0.2,
      websiteUrl: body.websiteUrl,
      category: body.category,
      createdAt: now,
      updatedAt: now,
    }
    await resolve(this.repo.upsertProvider(stored))
    const initial = body.initialModelId?.trim()
    if (initial) {
      const cfg = modelDefaults(stored, initial)
      const model: StoredLlmModel = {
        id: randomUUID(),
        providerId,
        modelId: initial,
        ...cfg,
        createdAt: now,
        updatedAt: now,
      }
      await resolve(this.repo.upsertModel(model))
      const active = await resolve(this.repo.getActiveModelId())
      if (!active) await resolve(this.repo.setActiveModel(model.id))
    }
    return this.toProviderEntry(stored)
  }

  async updateProvider(id: string, body: UpdateLlmProviderRequest): Promise<LlmProviderEntry> {
    await this.bootstrap()
    const existing = await resolve(this.repo.findProviderById(id))
    if (!existing) throw new Error('provider not found')
    if (body.wireFormat && !wireFormatSupported(body.wireFormat)) {
      throw new Error(`wire format not supported yet: ${body.wireFormat}`)
    }
    const updated: StoredLlmProvider = {
      ...existing,
      name: body.name?.trim() || existing.name,
      baseUrl: body.baseUrl?.trim() || existing.baseUrl,
      apiKey: body.apiKey?.trim() ? body.apiKey.trim() : existing.apiKey,
      wireFormat: body.wireFormat ?? existing.wireFormat,
      authStrategy: body.authStrategy ?? existing.authStrategy,
      temperature: body.temperature ?? existing.temperature,
      updatedAt: new Date().toISOString(),
    }
    await resolve(this.repo.upsertProvider(updated))
    return this.toProviderEntry(updated)
  }

  async addModel(body: AddLlmModelRequest): Promise<LlmModelEntry> {
    await this.bootstrap()
    const provider = await resolve(this.repo.findProviderById(body.providerId))
    if (!provider) throw new Error('provider not found')
    const modelId = body.modelId.trim()
    if (!modelId) throw new Error('modelId required')
    const dup = (await resolve(this.repo.modelsForProvider(body.providerId))).find(
      (m) => m.modelId === modelId,
    )
    if (dup) throw new Error(`model already exists: ${modelId}`)
    const now = new Date().toISOString()
    const cfg = modelDefaults(provider, modelId, {
      contextTokens: body.contextTokens,
      compressThresholdTokens: body.compressThresholdTokens,
      supportedReasoningEfforts: body.supportedReasoningEfforts,
      defaultReasoningEffort: body.defaultReasoningEffort,
    })
    const stored: StoredLlmModel = {
      id: randomUUID(),
      providerId: body.providerId,
      modelId,
      label: body.label?.trim() || undefined,
      ...cfg,
      createdAt: now,
      updatedAt: now,
    }
    await resolve(this.repo.upsertModel(stored))
    const active = await resolve(this.repo.getActiveModelId())
    if (!active) await resolve(this.repo.setActiveModel(stored.id))
    return this.toModelEntry(stored, active === stored.id || !active, provider)
  }

  async updateModel(id: string, body: UpdateLlmModelRequest): Promise<LlmModelEntry> {
    await this.bootstrap()
    const existing = await resolve(this.repo.findModelById(id))
    if (!existing) throw new Error('model not found')
    const provider = await resolve(this.repo.findProviderById(existing.providerId))
    if (!provider) throw new Error('provider not found')
    const updated: StoredLlmModel = {
      ...existing,
      label: body.label !== undefined ? body.label?.trim() || undefined : existing.label,
      contextTokens: body.contextTokens ?? existing.contextTokens,
      compressThresholdTokens: body.compressThresholdTokens ?? existing.compressThresholdTokens,
      supportedReasoningEfforts:
        body.supportedReasoningEfforts ?? existing.supportedReasoningEfforts,
      defaultReasoningEffort: body.defaultReasoningEffort ?? existing.defaultReasoningEffort,
      updatedAt: new Date().toISOString(),
    }
    await resolve(this.repo.upsertModel(updated))
    const active = await resolve(this.repo.getActiveModelId())
    return this.toModelEntry(updated, active === id, provider)
  }

  async activateModel(id: string): Promise<LlmModelEntry> {
    await this.bootstrap()
    const model = await resolve(this.repo.findModelById(id))
    if (!model) throw new Error('model not found')
    const provider = await resolve(this.repo.findProviderById(model.providerId))
    if (!provider) throw new Error('provider not found')
    await resolve(this.repo.setActiveModel(id))
    log.info({ id, modelId: model.modelId, provider: provider.name }, 'active llm model')
    return this.toModelEntry(model, true, provider)
  }

  async removeProvider(id: string): Promise<void> {
    await this.bootstrap()
    if (!(await resolve(this.repo.removeProvider(id)))) throw new Error('provider not found')
  }

  async removeModel(id: string): Promise<void> {
    await this.bootstrap()
    if (!(await resolve(this.repo.removeModel(id)))) throw new Error('model not found')
  }

  async getActiveProfile(): Promise<LlmProviderProfile | null> {
    await this.bootstrap()
    const activeId = await resolve(this.repo.getActiveModelId())
    if (!activeId) return null
    return this.getProfileForHubModelAsync(activeId)
  }

  getProfileForHubModel(hubModelId: string): LlmProviderProfile | null {
    const model = this.repo.findModelById(hubModelId)
    if (model instanceof Promise) {
      throw new Error('getProfileForHubModel sync unavailable')
    }
    if (!model) return null
    const provider = this.repo.findProviderById(model.providerId)
    if (provider instanceof Promise || !provider) return null
    return this.toProfile(provider, model.modelId)
  }

  async getProfileForHubModelAsync(hubModelId: string): Promise<LlmProviderProfile | null> {
    await this.bootstrap()
    const model = await resolve(this.repo.findModelById(hubModelId))
    if (!model) return null
    const provider = await resolve(this.repo.findProviderById(model.providerId))
    if (!provider) return null
    return this.toProfile(provider, model.modelId)
  }

  async getModelEntry(hubModelId: string): Promise<LlmModelEntry | null> {
    await this.bootstrap()
    const model = await resolve(this.repo.findModelById(hubModelId))
    if (!model) return null
    const provider = await resolve(this.repo.findProviderById(model.providerId))
    const active = await resolve(this.repo.getActiveModelId())
    return this.toModelEntry(model, active === hubModelId, provider)
  }

  /** 会话默认推理强度：模型 default，可被 session 覆盖 */
  resolveReasoningEffort(
    hubModelId: string,
    sessionOverride?: LlmReasoningEffort,
    runOverride?: LlmReasoningEffort,
  ): LlmReasoningEffort {
    if (runOverride) return runOverride
    if (sessionOverride) return sessionOverride
    const model = this.repo.findModelById(hubModelId)
    if (model instanceof Promise) return 'off'
    return model?.defaultReasoningEffort ?? 'off'
  }

  async *stream(
    messages: LlmMessage[],
    signal: AbortSignal,
    tools?: OpenAiTool[],
    options?: import('../llm-provider').LlmStreamOptions,
  ): AsyncIterable<import('../llm-provider').LlmStreamItem> {
    const profile =
      (options?.hubModelId ? await this.getProfileForHubModelAsync(options.hubModelId) : null) ??
      (await this.getActiveProfile())
    if (!profile || !profileHasKey(profile)) {
      yield* this.stub.stream(messages, signal, tools, options)
      return
    }
    if (!wireFormatSupported(profile.wireFormat)) {
      throw new Error(`active provider wire format not supported: ${profile.wireFormat}`)
    }
    const reasoningEffort =
      options?.reasoningEffort && options.reasoningEffort !== 'off'
        ? options.reasoningEffort
        : undefined
    yield* streamWithProfile({
      profile,
      messages,
      signal,
      tools,
      reasoningEffort,
      systemPrompt: options?.systemPrompt,
    })
  }

  private toProfile(stored: StoredLlmProvider, modelId: string): LlmProviderProfile {
    const normalized = normalizeStoredProvider(stored)
    return {
      id: normalized.id,
      name: normalized.name,
      presetId: normalized.presetId,
      baseUrl: normalized.baseUrl,
      apiKey: normalized.apiKey,
      model: modelId,
      wireFormat: normalized.wireFormat,
      authStrategy: normalized.authStrategy,
      temperature: normalized.temperature,
      websiteUrl: normalized.websiteUrl,
      category: normalized.category,
      createdAt: normalized.createdAt,
      updatedAt: normalized.updatedAt,
    }
  }

  private toProviderEntry(stored: StoredLlmProvider): LlmProviderEntry {
    return {
      id: stored.id,
      name: stored.name,
      presetId: stored.presetId,
      baseUrl: stored.baseUrl,
      wireFormat: stored.wireFormat,
      authStrategy: stored.authStrategy,
      temperature: stored.temperature,
      websiteUrl: stored.websiteUrl,
      category: stored.category,
      hasApiKey: Boolean(stored.apiKey?.trim()),
      apiKeyMasked: maskApiKey(stored.apiKey),
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    }
  }

  private modelEntries(data: LlmHubData, activeModelId: string | null): LlmModelEntry[] {
    const providerMap = new Map(data.providers.map((p) => [p.id, p]))
    return data.models.map((m) =>
      this.toModelEntry(m, m.id === activeModelId, providerMap.get(m.providerId)),
    )
  }

  private toModelEntry(
    stored: StoredLlmModel,
    active: boolean,
    provider?: StoredLlmProvider,
  ): LlmModelEntry {
    const overrides = {
      contextTokens: stored.contextTokens,
      compressThresholdTokens: stored.compressThresholdTokens,
      supportedReasoningEfforts: stored.supportedReasoningEfforts,
      defaultReasoningEffort: stored.defaultReasoningEffort,
    }
    const cfg = provider
      ? modelDefaults(provider, stored.modelId, overrides)
      : (() => {
          const d = inferModelConfigDefaults({ modelId: stored.modelId })
          return {
            contextTokens: overrides.contextTokens ?? d.contextTokens,
            compressThresholdTokens: overrides.compressThresholdTokens ?? d.compressThresholdTokens,
            supportedReasoningEfforts:
              overrides.supportedReasoningEfforts ?? d.supportedReasoningEfforts,
            defaultReasoningEffort: overrides.defaultReasoningEffort ?? d.defaultReasoningEffort,
          }
        })()
    return {
      id: stored.id,
      providerId: stored.providerId,
      modelId: stored.modelId,
      label: stored.label,
      active,
      ...cfg,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    }
  }
}
