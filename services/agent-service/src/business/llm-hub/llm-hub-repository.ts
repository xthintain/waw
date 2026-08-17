import type { LlmAuthStrategy, LlmReasoningEffort, LlmWireFormat } from '@waw/shared-types'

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
  /** DeepSeek DSML 兼容；缺省视为 false */
  dsmlCompat?: boolean
  createdAt: string
  updatedAt: string
}

export interface StoredLlmModel {
  id: string
  providerId: string
  modelId: string
  label?: string
  contextTokens: number
  compressThresholdTokens: number
  supportedReasoningEfforts: LlmReasoningEffort[]
  defaultReasoningEffort: LlmReasoningEffort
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
