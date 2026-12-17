// LlmHubService：供应商与模型分表，PostgreSQL 持久化（JSON 仅测试/迁移）。
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { Optional } from '@nestjs/common'
import {
  LLM_PROVIDER_PRESETS,
  getPresetById,
  inferModelConfigDefaults,
  prepareMessagesForWire,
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
import { log, resolve } from './llm-hub-utils'
import {
  modelDefaults,
  modelEntries,
  normalizeCapabilities,
  normalizeStoredProvider,
  toModelEntry,
  toProviderEntry,
} from './llm-hub-mappers'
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
import type { OpenAiTool } from '../tools/surface/tool-registry'
import { StubLlm } from '../stub-llm'
import { DEFAULT_OCR_BASE_URL, DEFAULT_OCR_MODEL } from '../ocr/ocr-settings'
import { resolveOcrMaxTokens } from '../ocr/ocr-max-tokens'

import {
  probeAllModelsChat,
  probeConnection,
  probeModelChat,
  probeProviderHealthCheck,
  probeProviderModels,
} from './llm-hub-probe'

function sanitizeReasoningEffortMap(
  raw: Partial<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue
    const k = key.trim()
    const v = value.trim()
    if (k && v) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** LLM Hub 中 OCR vision 供应商 category；与聊天模型同仓，供 read_image 使用。 */
export const OCR_HUB_CATEGORY = 'ocr'
export const OCR_HUB_PROVIDER_NAME = 'OCR Vision'

export class LlmHubService implements LlmProvider {
  readonly repo: LlmHubRepository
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
    return this.toProfile(provider, model.modelId, model)
  }

  async getProfileForHubModelAsync(hubModelId: string): Promise<LlmProviderProfile | null> {
    await this.bootstrap()
    const model = await resolve(this.repo.findModelById(hubModelId))
    if (!model) return null
    const provider = await resolve(this.repo.findProviderById(model.providerId))
    if (!provider) return null
    return this.toProfile(provider, model.modelId, model)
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
    return this.resolveHubModelRefIn(await this.snapshot(), ref)
  }

  private resolveHubModelRefIn(snap: LlmHubSnapshot, ref?: string | null): string | null {
    const t = (ref ?? '').trim()
    if (!t) return snap.activeModelId
    const byId = snap.models.find((m) => m.id === t)
    if (byId) return byId.id
    const byName = snap.models.filter((m) => m.modelId === t || (m.label && m.label === t))
    if (byName.length === 0) return null
    if (byName.length > 1) {
      // 同一上游模型名可能同时挂在多个供应商下；挑 active/第一条是既定优先级，
      // 但要把歧义记下来，避免「请求落到另一个同名模型」时无从排查。
      log.warn(
        {
          ref: t,
          candidates: byName.map((m) => ({ id: m.id, providerId: m.providerId, active: m.active })),
          event: 'llm.model.ref.ambiguous',
        },
        'model ref matches multiple hub entries',
      )
    }
    return byName.find((m) => m.active)?.id ?? byName[0]!.id
  }

  /**
   * 解析「一次 run 用哪个模型」。返回三种明确结果，调用方必须区分：
   * - `hubModelId`：唯一可用的 Hub 条目 id（可缺席，表示 Hub 里没有任何模型）。
   * - `missingRequested`：客户端显式指定的模型找不到。**调用方必须报错**，不能
   *   换成 active 继续跑，否则请求会静默落到另一个模型上。
   * - `staleSessionModel`：会话绑定过的模型已被删除/失效，已回退到 Hub active；
   *   调用方应记 warn 并把新 id 写回会话，避免下一轮重复回退。
   */
  async resolveRunModelRef(
    requested?: string | null,
    sessionModelId?: string | null,
  ): Promise<{ hubModelId?: string; missingRequested?: string; staleSessionModel?: string }> {
    const snap = await this.snapshot()
    const want = (requested ?? '').trim()
    if (want) {
      const id = this.resolveHubModelRefIn(snap, want)
      return id ? { hubModelId: id } : { missingRequested: want }
    }
    const bound = (sessionModelId ?? '').trim()
    if (bound) {
      const id = this.resolveHubModelRefIn(snap, bound)
      if (id) return { hubModelId: id }
      return { hubModelId: snap.activeModelId ?? undefined, staleSessionModel: bound }
    }
    return { hubModelId: snap.activeModelId ?? undefined }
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
    const requested = options?.hubModelId?.trim()
    let profile: LlmProviderProfile | null = null
    let hubModelId = requested
    if (requested) {
      profile = await this.getProfileForHubModelAsync(requested)
      if (!profile) {
        // modelId 允许是 Hub 条目 UUID、上游模型名或 label（subagent/workflow
        // 调用方按此契约传值）。先归一成条目 id 再取 profile。
        const resolvedId = await this.resolveHubModelRef(requested)
        if (resolvedId && resolvedId !== requested) {
          profile = await this.getProfileForHubModelAsync(resolvedId)
          hubModelId = resolvedId
        }
      }
      if (!profile) {
        // 关键不变量：显式指定了模型就不能静默改用 active 模型。
        // 旧行为会把请求发到「当前 active」——表现为会话明明选了 A，实际请求
        // 落到另一个可用模型 B 上，且日志里 hubModelId 仍是 A。
        log.error(
          {
            layer: 'llm',
            event: 'llm.model.missing',
            requestedHubModelId: requested,
          },
          'requested llm model not found; refusing to fall back to active model',
        )
        throw new Error(`LLM model not found: ${requested}`)
      }
    } else {
      profile = await this.getActiveProfile()
    }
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
        // 实际使用的条目 id；与 requestedHubModelId 不同说明按名字/别名归一过。
        hubModelId,
        requestedHubModelId: requested,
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
    return probeModelChat(this, hubModelId)
  }

  /** 批量探活全部已配置模型；失败者禁用。 */
  async probeAllModelsChat(): Promise<LlmProbeChatBatchResult> {
    return probeAllModelsChat(this)
  }

  async probeProviderModels(providerId: string): Promise<ProbeModelsResult> {
    return probeProviderModels(this, providerId)
  }

  async probeProviderHealthCheck(providerId: string): Promise<ProbeHealthResult> {
    return probeProviderHealthCheck(this, providerId)
  }

  /** 未入库探测（添加供应商前用自定义 baseUrl） */
  async probeConnection(input: {
    baseUrl: string
    apiKey?: string
    authStrategy?: import('@waw/shared-types').LlmAuthStrategy
    wireFormat?: import('@waw/shared-types').LlmWireFormat
  }): Promise<{ models: ProbeModelsResult; health: ProbeHealthResult }> {
    return probeConnection(this, input)
  }

  toProfile(
    stored: StoredLlmProvider,
    modelId: string,
    model?: StoredLlmModel,
  ): LlmProviderProfile {
    const normalized = normalizeStoredProvider(stored)
    const maxOutputTokens =
      typeof model?.maxOutputTokens === 'number' &&
      Number.isFinite(model.maxOutputTokens) &&
      Math.floor(model.maxOutputTokens) > 0
        ? Math.floor(model.maxOutputTokens)
        : undefined
    const reasoningEffortMap = sanitizeReasoningEffortMap(model?.reasoningEffortMap)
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
      ...(model?.reasoningDialect?.trim()
        ? { reasoningDialect: model.reasoningDialect.trim() }
        : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(typeof model?.reasoningEnabled === 'boolean'
        ? { reasoningEnabled: model.reasoningEnabled }
        : {}),
      ...(reasoningEffortMap ? { reasoningEffortMap } : {}),
    }
  }

  private toProviderEntry(stored: StoredLlmProvider): LlmProviderEntry {
    return toProviderEntry(stored)
  }

  private modelEntries(data: LlmHubData, activeModelId: string | null): LlmModelEntry[] {
    return modelEntries(data, activeModelId)
  }

  private toModelEntry(
    stored: StoredLlmModel,
    active: boolean,
    provider?: StoredLlmProvider,
  ): LlmModelEntry {
    return toModelEntry(stored, active, provider)
  }
}
