import {
  DEFAULT_LLM_MODEL_CAPABILITIES,
  type LlmModelCapabilities,
  type LlmReasoningEffort,
} from '@waw/shared-types'
import type { PrismaService } from '../../db/prisma.service'
import type {
  LlmHubData,
  LlmHubRepository,
  StoredLlmModel,
  StoredLlmProvider,
} from './llm-hub-repository'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('llm-hub-prisma-repository', 'db', 'basic')

function toIso(d: Date): string {
  return d.toISOString()
}

const EFFORTS = new Set<LlmReasoningEffort>([
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])

function reasoning(raw: string): LlmReasoningEffort {
  return EFFORTS.has(raw as LlmReasoningEffort) ? (raw as LlmReasoningEffort) : 'off'
}

function mapJson(raw: unknown): Partial<Record<string, string>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Partial<Record<string, string>> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'string') out[key] = value
  }
  return out
}

function capabilitiesJson(raw: unknown): LlmModelCapabilities {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_LLM_MODEL_CAPABILITIES }
  }
  const o = raw as Record<string, unknown>
  return {
    chat: o.chat !== false,
    vision: o.vision !== false,
    imageGeneration: o.imageGeneration !== false,
  }
}

export class PrismaLlmHubRepository implements LlmHubRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async settings() {
    return this.prisma.wawLlmHubSettings.upsert({
      where: { id: 'global' },
      create: { id: 'global' },
      update: {},
    })
  }

  async load(): Promise<LlmHubData> {
    const [settings, providers, models] = await Promise.all([
      this.settings(),
      this.prisma.wawLlmProvider.findMany({ orderBy: { createdAt: 'asc' } }),
      this.prisma.wawLlmModel.findMany({ orderBy: { createdAt: 'asc' } }),
    ])
    log.debug(
      { providersCount: providers.length, modelsCount: models.length },
      'llm-hub prisma load',
    )
    return {
      activeModelId: settings.activeModelId,
      providers: providers.map((p) => ({
        id: p.id,
        name: p.name,
        presetId: p.presetId ?? undefined,
        baseUrl: p.baseUrl,
        apiKey: p.apiKey ?? undefined,
        wireFormat: p.wireFormat as StoredLlmProvider['wireFormat'],
        authStrategy: p.authStrategy as StoredLlmProvider['authStrategy'],
        temperature: p.temperature,
        websiteUrl: p.websiteUrl ?? undefined,
        category: p.category ?? undefined,
        createdAt: toIso(p.createdAt),
        updatedAt: toIso(p.updatedAt),
      })),
      models: models.map((m) => ({
        id: m.id,
        providerId: m.providerId,
        modelId: m.modelId,
        label: m.label ?? undefined,
        enabled: m.enabled !== false,
        capabilities: capabilitiesJson(m.capabilities),
        contextTokens: m.contextTokens,
        compressThresholdTokens: m.compressThresholdTokens,
        maxOutputTokens: m.maxOutputTokens ?? 65536,
        reasoningEnabled: m.reasoningEnabled !== false,
        reasoningDialect: m.reasoningDialect || 'auto',
        supportedReasoningEfforts: m.supportedReasoningEfforts.map(reasoning),
        defaultReasoningEffort: reasoning(m.defaultReasoningEffort),
        reasoningEffortMap: mapJson(m.reasoningEffortMap),
        createdAt: toIso(m.createdAt),
        updatedAt: toIso(m.updatedAt),
      })),
    }
  }

  async upsertProvider(provider: StoredLlmProvider): Promise<StoredLlmProvider> {
    log.debug({ id: provider.id, name: provider.name }, 'llm-hub prisma upsert provider')
    await this.prisma.wawLlmProvider.upsert({
      where: { id: provider.id },
      create: {
        id: provider.id,
        name: provider.name,
        presetId: provider.presetId,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        wireFormat: provider.wireFormat,
        authStrategy: provider.authStrategy,
        temperature: provider.temperature,
        websiteUrl: provider.websiteUrl,
        category: provider.category,
        createdAt: new Date(provider.createdAt),
        updatedAt: new Date(provider.updatedAt),
      },
      update: {
        name: provider.name,
        presetId: provider.presetId,
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        wireFormat: provider.wireFormat,
        authStrategy: provider.authStrategy,
        temperature: provider.temperature,
        websiteUrl: provider.websiteUrl,
        category: provider.category,
        updatedAt: new Date(provider.updatedAt),
      },
    })
    return provider
  }

  async upsertModel(model: StoredLlmModel): Promise<StoredLlmModel> {
    log.debug(
      { id: model.id, providerId: model.providerId, modelId: model.modelId },
      'llm-hub prisma upsert model',
    )
    await this.prisma.wawLlmModel.upsert({
      where: { id: model.id },
      create: {
        id: model.id,
        providerId: model.providerId,
        modelId: model.modelId,
        label: model.label,
        enabled: model.enabled,
        capabilities: { ...model.capabilities },
        contextTokens: model.contextTokens,
        compressThresholdTokens: model.compressThresholdTokens,
        maxOutputTokens: model.maxOutputTokens,
        reasoningEnabled: model.reasoningEnabled,
        reasoningDialect: model.reasoningDialect,
        supportedReasoningEfforts: [...model.supportedReasoningEfforts],
        defaultReasoningEffort: model.defaultReasoningEffort,
        reasoningEffortMap: model.reasoningEffortMap ?? undefined,
        createdAt: new Date(model.createdAt),
        updatedAt: new Date(model.updatedAt),
      },
      update: {
        modelId: model.modelId,
        label: model.label,
        enabled: model.enabled,
        capabilities: { ...model.capabilities },
        contextTokens: model.contextTokens,
        compressThresholdTokens: model.compressThresholdTokens,
        maxOutputTokens: model.maxOutputTokens,
        reasoningEnabled: model.reasoningEnabled,
        reasoningDialect: model.reasoningDialect,
        supportedReasoningEfforts: [...model.supportedReasoningEfforts],
        defaultReasoningEffort: model.defaultReasoningEffort,
        reasoningEffortMap: model.reasoningEffortMap ?? undefined,
        updatedAt: new Date(model.updatedAt),
      },
    })
    return model
  }

  async removeProvider(id: string): Promise<boolean> {
    const existing = await this.prisma.wawLlmProvider.findUnique({ where: { id } })
    if (!existing) return false
    log.debug({ id }, 'llm-hub prisma remove provider')
    const settings = await this.settings()
    const models = await this.prisma.wawLlmModel.findMany({ where: { providerId: id } })
    const modelIds = new Set(models.map((m) => m.id))
    await this.prisma.wawLlmProvider.delete({ where: { id } })
    if (settings.activeModelId && modelIds.has(settings.activeModelId)) {
      const next = await this.prisma.wawLlmModel.findFirst({ orderBy: { createdAt: 'asc' } })
      await this.setActiveModel(next?.id ?? null)
    }
    return true
  }

  async removeModel(id: string): Promise<boolean> {
    const existing = await this.prisma.wawLlmModel.findUnique({ where: { id } })
    if (!existing) return false
    log.debug({ id }, 'llm-hub prisma remove model')
    await this.prisma.wawLlmModel.delete({ where: { id } })
    const settings = await this.settings()
    if (settings.activeModelId === id) {
      const next = await this.prisma.wawLlmModel.findFirst({ orderBy: { createdAt: 'asc' } })
      await this.setActiveModel(next?.id ?? null)
    }
    return true
  }

  async setActiveModel(id: string | null): Promise<void> {
    await this.prisma.wawLlmHubSettings.upsert({
      where: { id: 'global' },
      create: { id: 'global', activeModelId: id },
      update: { activeModelId: id },
    })
    log.debug({ activeModelId: id }, 'llm-hub prisma set active model')
  }

  async getActiveModelId(): Promise<string | null> {
    const s = await this.settings()
    return s.activeModelId
  }

  async findProviderById(id: string): Promise<StoredLlmProvider | undefined> {
    const data = await this.load()
    return data.providers.find((p) => p.id === id)
  }

  async findModelById(id: string): Promise<StoredLlmModel | undefined> {
    const data = await this.load()
    return data.models.find((m) => m.id === id)
  }

  async modelsForProvider(providerId: string): Promise<StoredLlmModel[]> {
    const data = await this.load()
    return data.models.filter((m) => m.providerId === providerId)
  }

  async importFromLegacy(data: LlmHubData): Promise<void> {
    log.debug(
      { providersCount: data.providers.length, modelsCount: data.models.length },
      'llm-hub prisma import from legacy',
    )
    for (const p of data.providers) {
      await this.upsertProvider(p)
    }
    for (const m of data.models) {
      await this.upsertModel(m)
    }
    await this.setActiveModel(data.activeModelId)
  }
}
