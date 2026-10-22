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
  prepareMessagesForWire,
  probeProviderHealth,
  probeRemoteModels,
  streamWithProfile,
  wireFormatSupported,
  type LlmProviderProfile,
  type ProbeHealthResult,
  type ProbeModelsResult,
} from '@waw/llm-compat'
import {
  DEFAULT_LLM_MODEL_CAPABILITIES,
  type AddLlmModelRequest,
  type InstallLlmFromPresetRequest,
  type InstallLlmFromPresetResult,
  type InstallLlmProviderRequest,
  type LlmHubSnapshot,
  type LlmModelCapabilities,
  type LlmModelEntry,
  type LlmProbeChatBatchResult,
  type LlmProbeChatResult,
  type LlmProviderEntry,
  type LlmProviderPresetDto,
  type LlmReasoningEffort,
  type UpdateLlmModelRequest,
  type UpdateLlmProviderRequest,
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
import { DEFAULT_OCR_BASE_URL, DEFAULT_OCR_MODEL } from '../ocr/ocr-settings'
import { resolveOcrMaxTokens } from '../ocr/ocr-max-tokens'

const log = rootLogger.child({ module: 'llm-hub' })

/** LLM Hub 中 OCR vision 供应商 category；与聊天模型同仓，供 read_image 使用。 */
export const OCR_HUB_CATEGORY = 'ocr'
export const OCR_HUB_PROVIDER_NAME = 'OCR Vision'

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

function normalizeCapabilities(
  partial?: Partial<LlmModelCapabilities> | null,
): LlmModelCapabilities {
  return {
    chat: partial?.chat !== false,
    vision: partial?.vision !== false,
    imageGeneration: partial?.imageGeneration !== false,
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
      | 'maxOutputTokens'
      | 'enabled'
      | 'capabilities'
      | 'reasoningEnabled'
      | 'reasoningDialect'
      | 'supportedReasoningEfforts'
      | 'defaultReasoningEffort'
      | 'reasoningEffortMap'
    >
  >,
): Pick<
  StoredLlmModel,
  | 'contextTokens'
  | 'compressThresholdTokens'
  | 'maxOutputTokens'
  | 'enabled'
  | 'capabilities'
  | 'reasoningEnabled'
  | 'reasoningDialect'
  | 'supportedReasoningEfforts'
  | 'defaultReasoningEffort'
  | 'reasoningEffortMap'
> {
  const d = inferModelConfigDefaults({
    presetId: provider.presetId,
    modelId,
    wireFormat: provider.wireFormat,
  })
  return {
    contextTokens: overrides?.contextTokens ?? d.contextTokens,
    compressThresholdTokens: overrides?.compressThresholdTokens ?? d.compressThresholdTokens,
    maxOutputTokens: overrides?.maxOutputTokens ?? 65536,
    enabled: overrides?.enabled !== false,
    capabilities: normalizeCapabilities(overrides?.capabilities ?? DEFAULT_LLM_MODEL_CAPABILITIES),
    reasoningEnabled: overrides?.reasoningEnabled !== false,
    reasoningDialect: overrides?.reasoningDialect?.trim() || 'auto',
    supportedReasoningEfforts: overrides?.supportedReasoningEfforts ?? d.supportedReasoningEfforts,
    defaultReasoningEffort: overrides?.defaultReasoningEffort ?? d.defaultReasoningEffort,
    reasoningEffortMap: overrides?.reasoningEffortMap,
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

    // 补齐 supportedReasoningEfforts：过窄时整表替换；已有旧四档时并入新档，不改 default。
    for (const m of data.models) {
      const provider = providerMap.get(m.providerId)
      if (!provider) continue
      const inferred = inferModelConfigDefaults({
        presetId: provider.presetId,
        modelId: m.modelId,
        wireFormat: provider.wireFormat,
      })
      const stored = m.supportedReasoningEfforts ?? []
      const inferredList = inferred.supportedReasoningEfforts
      const inferredSet = new Set(inferredList)
      const id = m.modelId.toLowerCase()
      const isSelfHost =
        provider.presetId === 'sglang' ||
        provider.presetId === 'vllm' ||
        (provider.presetId ?? '').toLowerCase().includes('sglang') ||
        (provider.presetId ?? '').toLowerCase().includes('vllm')
      const tooNarrow =
        inferred.supportedReasoningEfforts.length > 1 &&
        stored.length <= 1 &&
        (isSelfHost ||
          id.includes('deepseek') ||
          id.includes('flash') ||
          inferred.supportedReasoningEfforts.includes('high'))
      const missingTiers = inferredList.some((e) => !stored.includes(e))
      const staleTiers = stored.some((e) => !inferredSet.has(e))
      if (!tooNarrow && !missingTiers && !staleTiers) continue
      const next = inferredList
      if (next.length === stored.length && next.every((e, i) => e === stored[i])) continue
      const fixed: StoredLlmModel = {
        ...m,
        supportedReasoningEfforts: next,
        updatedAt: new Date().toISOString(),
      }
      await resolve(this.repo.upsertModel(fixed))
      log.info(
        { id: m.id, modelId: m.modelId, supportedTooNarrow: tooNarrow, missingTiers },
        'expanded model supportedReasoningEfforts',
      )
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

    await this.ensureOcrBoundFromEnv()
  }

  /**
   * 将 OCR_* 绑定进 LLM Hub（category=ocr），与聊天模型同一 Hub。
   * 不改写 active chat model。返回 OCR 用的 hub model uuid。
   */
  async ensureOcrBoundFromEnv(
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<{ hubModelId: string; contextTokens: number } | null> {
    await this.bootstrap()
    const apiKey = (env.OCR_API_KEY ?? '').trim()
    if (!apiKey) return null

    const baseUrl = (env.OCR_BASE_URL ?? DEFAULT_OCR_BASE_URL).trim().replace(/\/+$/, '')
    const modelId = (env.OCR_MODEL ?? DEFAULT_OCR_MODEL).trim() || DEFAULT_OCR_MODEL
    const explicitHubId = (env.OCR_HUB_MODEL_ID ?? '').trim()
    const now = new Date().toISOString()
    const data = await resolve(this.repo.load())

    if (explicitHubId) {
      const existing = data.models.find((m) => m.id === explicitHubId)
      if (existing) {
        const provider = data.providers.find((p) => p.id === existing.providerId)
        if (provider) {
          await resolve(
            this.repo.upsertProvider({
              ...provider,
              apiKey,
              baseUrl,
              category: provider.category ?? OCR_HUB_CATEGORY,
              updatedAt: now,
            }),
          )
          return { hubModelId: existing.id, contextTokens: existing.contextTokens }
        }
      }
    }

    let provider =
      data.providers.find((p) => p.category === OCR_HUB_CATEGORY) ??
      data.providers.find(
        (p) => p.name === OCR_HUB_PROVIDER_NAME || p.baseUrl.replace(/\/+$/, '') === baseUrl,
      )

    if (!provider) {
      provider = {
        id: randomUUID(),
        name: OCR_HUB_PROVIDER_NAME,
        baseUrl,
        apiKey,
        wireFormat: 'openai_chat',
        authStrategy: 'bearer',
        temperature: 0,
        category: OCR_HUB_CATEGORY,
        createdAt: now,
        updatedAt: now,
      }
      await resolve(this.repo.upsertProvider(provider))
      log.info({ providerId: provider.id, baseUrl }, 'seeded OCR provider into LLM Hub')
    } else {
      provider = {
        ...provider,
        apiKey,
        baseUrl,
        category: OCR_HUB_CATEGORY,
        temperature: 0,
        updatedAt: now,
      }
      await resolve(this.repo.upsertProvider(provider))
    }

    const models = await resolve(this.repo.modelsForProvider(provider.id))
    let model = models.find((m) => m.modelId === modelId)
    const contextTokens = resolveOcrMaxTokens(modelId)
    if (!model) {
      const cfg = modelDefaults(provider, modelId, {
        contextTokens,
        compressThresholdTokens: Math.floor(contextTokens * 0.85),
      })
      model = {
        id: randomUUID(),
        providerId: provider.id,
        modelId,
        label: 'OCR',
        ...cfg,
        createdAt: now,
        updatedAt: now,
      }
      await resolve(this.repo.upsertModel(model))
      log.info({ hubModelId: model.id, modelId }, 'seeded OCR model into LLM Hub')
    } else if (model.contextTokens !== contextTokens) {
      model = {
        ...model,
        contextTokens,
        compressThresholdTokens: Math.floor(contextTokens * 0.85),
        label: model.label ?? 'OCR',
        updatedAt: now,
      }
      await resolve(this.repo.upsertModel(model))
    }

    return { hubModelId: model.id, contextTokens: model.contextTokens }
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
        requiresBaseUrl,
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
        requiresBaseUrl,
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
    const baseUrl = body.baseUrl?.trim() || preset.baseUrl
    if (preset.requiresBaseUrl && !body.baseUrl?.trim()) {
      throw new Error('该预设为自托管，请填写 Base URL（例如 http://192.168.x.x:30000/v1）')
    }
    if (!baseUrl) {
      throw new Error('baseUrl is required')
    }
    const now = new Date().toISOString()
    const providerId = randomUUID()
    const storedProvider: StoredLlmProvider = {
      id: providerId,
      name: body.name?.trim() || preset.name,
      presetId: preset.id,
      baseUrl,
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
      maxOutputTokens: body.maxOutputTokens,
      enabled: body.enabled,
      capabilities: body.capabilities
        ? normalizeCapabilities(body.capabilities)
        : DEFAULT_LLM_MODEL_CAPABILITIES,
      reasoningEnabled: body.reasoningEnabled,
      reasoningDialect: body.reasoningDialect,
      supportedReasoningEfforts: body.supportedReasoningEfforts,
      defaultReasoningEffort: body.defaultReasoningEffort,
      reasoningEffortMap: body.reasoningEffortMap,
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
    const nextModelId = body.modelId?.trim() || existing.modelId
    if (nextModelId !== existing.modelId) {
      const dup = (await resolve(this.repo.modelsForProvider(existing.providerId))).find(
        (m) => m.id !== id && m.modelId === nextModelId,
      )
      if (dup) throw new Error(`model already exists: ${nextModelId}`)
    }
    const updated: StoredLlmModel = {
      ...existing,
      modelId: nextModelId,
      label: body.label !== undefined ? body.label?.trim() || undefined : existing.label,
      enabled: body.enabled ?? existing.enabled,
      capabilities:
        body.capabilities !== undefined
          ? normalizeCapabilities({ ...existing.capabilities, ...body.capabilities })
          : normalizeCapabilities(existing.capabilities),
      contextTokens: body.contextTokens ?? existing.contextTokens,
      compressThresholdTokens: body.compressThresholdTokens ?? existing.compressThresholdTokens,
      maxOutputTokens: body.maxOutputTokens ?? existing.maxOutputTokens,
      reasoningEnabled: body.reasoningEnabled ?? existing.reasoningEnabled,
      reasoningDialect: body.reasoningDialect ?? existing.reasoningDialect,
      supportedReasoningEfforts:
        body.supportedReasoningEfforts ?? existing.supportedReasoningEfforts,
      defaultReasoningEffort: body.defaultReasoningEffort ?? existing.defaultReasoningEffort,
      reasoningEffortMap:
        body.reasoningEffortMap !== undefined
          ? body.reasoningEffortMap
          : existing.reasoningEffortMap,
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

  /**
   * 把用户/模型传入的 modelId 收成 Hub 条目 id。
   * 接受：条目 UUID、上游 model 名、label；重名时优先 active。
   */
  async resolveHubModelRef(ref?: string | null): Promise<string | null> {
    const snap = await this.snapshot()
    const t = (ref ?? '').trim()
    if (!t) return snap.activeModelId
    const byId = snap.models.find((m) => m.id === t)
    if (byId) return byId.id
    const byName = snap.models.filter((m) => m.modelId === t || (m.label && m.label === t))
    if (byName.length === 0) return null
    return byName.find((m) => m.active)?.id ?? byName[0]!.id
  }

  /** 会话默认推理强度：模型 default，可被 session 覆盖 */
  async resolveReasoningEffort(
    hubModelId: string,
    sessionOverride?: LlmReasoningEffort,
    runOverride?: LlmReasoningEffort,
  ): Promise<LlmReasoningEffort> {
    if (runOverride != null) return runOverride
    if (sessionOverride != null) return sessionOverride
    if (!hubModelId) return 'off'
    const model = await resolve(this.repo.findModelById(hubModelId))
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
    if (!profile) {
      yield* this.stub.stream(messages, signal, tools, options)
      return
    }
    if (!wireFormatSupported(profile.wireFormat)) {
      throw new Error(`active provider wire format not supported: ${profile.wireFormat}`)
    }
    // off 必须原样下发：SGLang 等默认开思考，丢弃 off 会导致首包极慢
    const reasoningEffort = options?.reasoningEffort
    const startedAt = Date.now()
    const outbound = prepareMessagesForWire(messages)
    log.info(
      {
        layer: 'llm',
        detail: 'basic',
        event: 'llm.request',
        model: profile.model,
        provider: profile.name,
        hubModelId: options?.hubModelId,
        msgs: outbound.length,
        msgsRaw: messages.length,
        reasoningEffort,
      },
      'llm stream start',
    )
    let chunks = 0
    try {
      for await (const item of streamWithProfile({
        profile,
        messages: outbound,
        signal,
        tools,
        reasoningEffort,
        systemPrompt: options?.systemPrompt,
      })) {
        chunks++
        yield item
      }
      log.info(
        {
          layer: 'llm',
          detail: 'basic',
          event: 'llm.finished',
          ms: Date.now() - startedAt,
          chunks,
        },
        'llm stream finished',
      )
    } catch (err) {
      log.warn(
        {
          layer: 'llm',
          detail: 'basic',
          event: 'llm.failed',
          ms: Date.now() - startedAt,
          chunks,
          err: err instanceof Error ? err.message : String(err),
        },
        'llm stream failed',
      )
      throw err
    }
  }

  /**
   * 单模型 mini-chat 探活：发一句极短对话，不写会话/消息库。
   * 失败时自动将该模型 enabled=false。
   */
  async probeModelChat(hubModelId: string): Promise<LlmProbeChatResult> {
    await this.bootstrap()
    const model = await resolve(this.repo.findModelById(hubModelId))
    if (!model) throw new Error(`model not found: ${hubModelId}`)
    const provider = await resolve(this.repo.findProviderById(model.providerId))
    if (!provider) throw new Error('provider not found')
    const profile = this.toProfile(provider, model.modelId)
    if (!wireFormatSupported(profile.wireFormat)) {
      return this.disableAfterProbeFail(model, {
        ok: false,
        status: 'unreachable',
        modelId: model.modelId,
        hubModelId,
        latencyMs: 0,
        detail: `unsupported wire format: ${profile.wireFormat}`,
      })
    }

    const started = Date.now()
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 20_000)
    let preview = ''
    try {
      const messages = prepareMessagesForWire([{ role: 'user', content: 'Reply with exactly: OK' }])
      for await (const item of streamWithProfile({
        profile,
        messages,
        signal: controller.signal,
        reasoningEffort: 'off',
      })) {
        if (item.type === 'text' || item.type === 'thinking') {
          preview += item.text
          if (preview.trim().length > 0) {
            controller.abort()
            break
          }
        }
      }
    } catch (err) {
      // 主动 abort 以截断流时，若已有预览仍算成功
      if (!preview.trim()) {
        const detail = err instanceof Error ? err.message : String(err)
        const latencyMs = Date.now() - started
        log.warn(
          { hubModelId, modelId: model.modelId, latencyMs, detail, event: 'llm.probe-chat.fail' },
          'model probe-chat failed',
        )
        clearTimeout(timer)
        return this.disableAfterProbeFail(model, {
          ok: false,
          status: 'unreachable',
          modelId: model.modelId,
          hubModelId,
          latencyMs,
          detail,
        })
      }
    } finally {
      clearTimeout(timer)
    }

    const latencyMs = Date.now() - started
    if (!preview.trim()) {
      return this.disableAfterProbeFail(model, {
        ok: false,
        status: 'unreachable',
        modelId: model.modelId,
        hubModelId,
        latencyMs,
        detail: 'empty response',
      })
    }
    log.info(
      { hubModelId, modelId: model.modelId, latencyMs, event: 'llm.probe-chat.ok' },
      'model probe-chat ok',
    )
    return {
      ok: true,
      status: 'healthy',
      modelId: model.modelId,
      hubModelId,
      latencyMs,
      preview: preview.trim().slice(0, 80),
    }
  }

  /** 批量探活全部已配置模型；失败者禁用。 */
  async probeAllModelsChat(): Promise<LlmProbeChatBatchResult> {
    await this.bootstrap()
    const data = await resolve(this.repo.load())
    const results: LlmProbeChatResult[] = []
    const disabledIds: string[] = []
    for (const model of data.models) {
      const result = await this.probeModelChat(model.id)
      results.push(result)
      if (result.disabled) disabledIds.push(model.id)
    }
    return { results, disabledIds }
  }

  private async disableAfterProbeFail(
    model: StoredLlmModel,
    result: LlmProbeChatResult,
  ): Promise<LlmProbeChatResult> {
    if (model.enabled) {
      const updated: StoredLlmModel = {
        ...model,
        enabled: false,
        updatedAt: new Date().toISOString(),
      }
      await resolve(this.repo.upsertModel(updated))
      log.info(
        { id: model.id, modelId: model.modelId, event: 'llm.probe-chat.disable' },
        'disabled model after probe-chat failure',
      )
      return { ...result, disabled: true }
    }
    return { ...result, disabled: false }
  }

  async probeProviderModels(providerId: string): Promise<ProbeModelsResult> {
    await this.bootstrap()
    const provider = await resolve(this.repo.findProviderById(providerId))
    if (!provider) throw new Error(`provider not found: ${providerId}`)
    return probeRemoteModels({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      authStrategy: provider.authStrategy,
      wireFormat: provider.wireFormat,
    })
  }

  async probeProviderHealthCheck(providerId: string): Promise<ProbeHealthResult> {
    await this.bootstrap()
    const provider = await resolve(this.repo.findProviderById(providerId))
    if (!provider) throw new Error(`provider not found: ${providerId}`)
    return probeProviderHealth({
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      authStrategy: provider.authStrategy,
      wireFormat: provider.wireFormat,
    })
  }

  /** 未入库探测（添加供应商前用自定义 baseUrl） */
  async probeConnection(input: {
    baseUrl: string
    apiKey?: string
    authStrategy?: import('@waw/shared-types').LlmAuthStrategy
    wireFormat?: import('@waw/shared-types').LlmWireFormat
  }): Promise<{ models: ProbeModelsResult; health: ProbeHealthResult }> {
    const base = {
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      authStrategy: input.authStrategy ?? 'bearer',
      wireFormat: input.wireFormat ?? 'openai_chat',
    }
    const [models, health] = await Promise.all([probeRemoteModels(base), probeProviderHealth(base)])
    return { models, health }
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
      maxOutputTokens: stored.maxOutputTokens,
      enabled: stored.enabled,
      capabilities: normalizeCapabilities(stored.capabilities),
      reasoningEnabled: stored.reasoningEnabled,
      reasoningDialect: stored.reasoningDialect,
      supportedReasoningEfforts: stored.supportedReasoningEfforts,
      defaultReasoningEffort: stored.defaultReasoningEffort,
      reasoningEffortMap: stored.reasoningEffortMap,
    }
    const cfg = provider
      ? modelDefaults(provider, stored.modelId, overrides)
      : {
          contextTokens: overrides.contextTokens,
          compressThresholdTokens: overrides.compressThresholdTokens,
          maxOutputTokens: overrides.maxOutputTokens ?? 65536,
          enabled: overrides.enabled !== false,
          capabilities: overrides.capabilities,
          reasoningEnabled: overrides.reasoningEnabled !== false,
          reasoningDialect: overrides.reasoningDialect || 'auto',
          supportedReasoningEfforts: overrides.supportedReasoningEfforts,
          defaultReasoningEffort: overrides.defaultReasoningEffort,
          reasoningEffortMap: overrides.reasoningEffortMap,
        }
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
