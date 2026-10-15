import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LlmReasoningEffort } from '@waw/shared-types'
import { inferModelConfigDefaults } from '@waw/llm-compat'
import type {
  LlmHubData,
  LlmHubRepository,
  StoredLlmModel,
  StoredLlmProvider,
} from './llm-hub-repository'
import { layerLogger } from '../../shared/logger'

const log = layerLogger('llm-hub-file-repository', 'db', 'basic')

interface StoreFile {
  activeModelId: string | null
  providers: StoredLlmProvider[]
  models: StoredLlmModel[]
}

interface LegacyStoredProvider extends StoredLlmProvider {
  model?: string
}

interface LegacyStoreFile {
  activeId?: string | null
  activeModelId?: string | null
  providers: LegacyStoredProvider[]
  models?: Partial<StoredLlmModel>[]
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

function normalizeReasoning(raw: unknown): LlmReasoningEffort {
  return typeof raw === 'string' && EFFORTS.has(raw as LlmReasoningEffort)
    ? (raw as LlmReasoningEffort)
    : 'off'
}

function normalizeModel(
  m: Partial<StoredLlmModel> & { providerId: string; modelId: string; id: string },
  provider?: StoredLlmProvider,
): StoredLlmModel {
  const defaults = inferModelConfigDefaults({
    presetId: provider?.presetId,
    modelId: m.modelId,
    wireFormat: provider?.wireFormat,
  })
  const now = new Date().toISOString()
  const caps = m.capabilities
  return {
    id: m.id,
    providerId: m.providerId,
    modelId: m.modelId,
    label: m.label,
    enabled: m.enabled !== false,
    capabilities: {
      chat: caps?.chat !== false,
      vision: caps?.vision !== false,
      imageGeneration: caps?.imageGeneration !== false,
    },
    contextTokens: m.contextTokens ?? defaults.contextTokens,
    compressThresholdTokens: m.compressThresholdTokens ?? defaults.compressThresholdTokens,
    maxOutputTokens: m.maxOutputTokens ?? 65536,
    reasoningEnabled: m.reasoningEnabled !== false,
    reasoningDialect: m.reasoningDialect?.trim() || 'auto',
    supportedReasoningEfforts: m.supportedReasoningEfforts ?? defaults.supportedReasoningEfforts,
    defaultReasoningEffort: normalizeReasoning(
      m.defaultReasoningEffort ?? defaults.defaultReasoningEffort,
    ),
    reasoningEffortMap: m.reasoningEffortMap,
    createdAt: m.createdAt ?? now,
    updatedAt: m.updatedAt ?? now,
  }
}

function migrateLegacy(raw: LegacyStoreFile): StoreFile {
  const providers = (raw.providers ?? []).map(({ model: _m, ...p }) => p)
  if (Array.isArray(raw.models) && raw.models.length > 0) {
    const providerMap = new Map(providers.map((p) => [p.id, p]))
    return {
      activeModelId: raw.activeModelId ?? null,
      providers,
      models: raw.models.map((m) =>
        normalizeModel(
          {
            id: m.id ?? randomUUID(),
            providerId: m.providerId!,
            modelId: m.modelId!,
            ...m,
          },
          providerMap.get(m.providerId!),
        ),
      ),
    }
  }

  const models: StoredLlmModel[] = []
  let activeModelId: string | null = null
  for (const old of raw.providers ?? []) {
    const { model, ...rest } = old
    if (model?.trim()) {
      const modelEntry = normalizeModel(
        {
          id: randomUUID(),
          providerId: old.id,
          modelId: model.trim(),
          createdAt: old.createdAt,
          updatedAt: old.updatedAt,
        },
        rest,
      )
      models.push(modelEntry)
      if (raw.activeId === old.id) activeModelId = modelEntry.id
    }
  }
  return { activeModelId: raw.activeModelId ?? activeModelId, providers, models }
}

/** 测试 / 无 DATABASE_URL 时的 JSON 文件实现 */
export class FileLlmHubRepository implements LlmHubRepository {
  constructor(private readonly filePath: string) {}

  load(): LlmHubData {
    if (!existsSync(this.filePath)) {
      return { activeModelId: null, providers: [], models: [] }
    }
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as LegacyStoreFile
      const data = migrateLegacy({
        activeId: raw.activeId ?? null,
        activeModelId: raw.activeModelId ?? null,
        providers: Array.isArray(raw.providers) ? raw.providers : [],
        models: raw.models,
      })
      log.debug(
        { providersCount: data.providers.length, modelsCount: data.models.length },
        'llm-hub file load',
      )
      return data
    } catch {
      return { activeModelId: null, providers: [], models: [] }
    }
  }

  private save(data: StoreFile): void {
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(this.filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  }

  upsertProvider(provider: StoredLlmProvider): StoredLlmProvider {
    const data = this.load()
    const idx = data.providers.findIndex((p) => p.id === provider.id)
    if (idx >= 0) data.providers[idx] = provider
    else data.providers.push(provider)
    this.save(data)
    log.debug({ id: provider.id }, 'llm-hub file upsert provider')
    return provider
  }

  upsertModel(model: StoredLlmModel): StoredLlmModel {
    const data = this.load()
    const idx = data.models.findIndex((m) => m.id === model.id)
    if (idx >= 0) data.models[idx] = model
    else data.models.push(model)
    this.save(data)
    log.debug({ id: model.id }, 'llm-hub file upsert model')
    return model
  }

  removeProvider(id: string): boolean {
    const data = this.load()
    const nextProviders = data.providers.filter((p) => p.id !== id)
    if (nextProviders.length === data.providers.length) return false
    const nextModels = data.models.filter((m) => m.providerId !== id)
    let activeModelId = data.activeModelId
    if (activeModelId && !nextModels.some((m) => m.id === activeModelId)) {
      activeModelId = nextModels[0]?.id ?? null
    }
    this.save({ activeModelId, providers: nextProviders, models: nextModels })
    log.debug({ id }, 'llm-hub file remove provider')
    return true
  }

  removeModel(id: string): boolean {
    const data = this.load()
    const next = data.models.filter((m) => m.id !== id)
    if (next.length === data.models.length) return false
    let activeModelId = data.activeModelId
    if (activeModelId === id) activeModelId = next[0]?.id ?? null
    this.save({ ...data, activeModelId, models: next })
    log.debug({ id }, 'llm-hub file remove model')
    return true
  }

  setActiveModel(id: string | null): void {
    const data = this.load()
    this.save({ ...data, activeModelId: id })
    log.debug({ activeModelId: id }, 'llm-hub file set active model')
  }

  getActiveModelId(): string | null {
    return this.load().activeModelId
  }

  findProviderById(id: string): StoredLlmProvider | undefined {
    return this.load().providers.find((p) => p.id === id)
  }

  findModelById(id: string): StoredLlmModel | undefined {
    return this.load().models.find((m) => m.id === id)
  }

  modelsForProvider(providerId: string): StoredLlmModel[] {
    return this.load().models.filter((m) => m.providerId === providerId)
  }
}
