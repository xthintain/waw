import type {
  LlmAuthStrategy,
  LlmModelCapabilities,
  LlmReasoningEffort,
  LlmWireFormat,
} from '@desktop/shared-types'

export interface StoredLlmProvider {
  id: string
  name: string
  presetId?: string
  baseUrl: string
  apiKey?: string
  wireFormat: LlmWireFormat
  authStrategy: LlmAuthStrategy
  temperature: number
  websiteUrl?: string
  category?: string
  createdAt: string
  updatedAt: string
}

export interface StoredLlmModel {
  id: string
  providerId: string
  modelId: string
  label?: string
  enabled: boolean
  capabilities: LlmModelCapabilities
  contextTokens: number
  compressThresholdTokens: number
  maxOutputTokens: number
  reasoningEnabled: boolean
  reasoningDialect: string
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
  reasoningEffortMap?: Partial<Record<string, string>>
  createdAt: string
  updatedAt: string
}

export interface LlmHubData {
  activeModelId: string | null
  providers: StoredLlmProvider[]
  models: StoredLlmModel[]
}

export interface LlmHubRepository {
  load(): Promise<LlmHubData> | LlmHubData
  upsertProvider(provider: StoredLlmProvider): Promise<StoredLlmProvider> | StoredLlmProvider
  upsertModel(model: StoredLlmModel): Promise<StoredLlmModel> | StoredLlmModel
  removeProvider(id: string): Promise<boolean> | boolean
  removeModel(id: string): Promise<boolean> | boolean
  setActiveModel(id: string | null): Promise<void> | void
  getActiveModelId(): Promise<string | null> | string | null
  findProviderById(
    id: string,
  ): Promise<StoredLlmProvider | undefined> | StoredLlmProvider | undefined
  findModelById(id: string): Promise<StoredLlmModel | undefined> | StoredLlmModel | undefined
  modelsForProvider(providerId: string): Promise<StoredLlmModel[]> | StoredLlmModel[]
  /** 一次性从 JSON 文件导入（DB 空库时） */
  importFromLegacy?(data: LlmHubData): Promise<void> | void
}
