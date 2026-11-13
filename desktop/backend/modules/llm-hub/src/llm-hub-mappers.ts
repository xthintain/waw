import type { LlmHubData, StoredLlmModel, StoredLlmProvider } from './llm-hub-repository'
// llm-hub 的存储模型 → DTO 映射与默认值推导（纯函数）。
// LlmHubService：供应商与模型分表，PostgreSQL 持久化（JSON 仅测试/迁移）。
import {
  inferAuthStrategy,
  inferModelConfigDefaults,
  inferWireFormatFromBaseUrl,
  maskApiKey,
} from '@desktop/llm-compat'
import {
  DEFAULT_LLM_MODEL_CAPABILITIES,
  type LlmModelCapabilities,
  type LlmModelEntry,
  type LlmProviderEntry,
} from '@desktop/shared-types'
import { log } from './llm-hub-utils'
export function normalizeStoredProvider(stored: StoredLlmProvider): StoredLlmProvider {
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

export function normalizeCapabilities(
  partial?: Partial<LlmModelCapabilities> | null,
): LlmModelCapabilities {
  return {
    chat: partial?.chat !== false,
    vision: partial?.vision !== false,
    imageGeneration: partial?.imageGeneration !== false,
  }
}

export function modelDefaults(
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

export function toProviderEntry(stored: StoredLlmProvider): LlmProviderEntry {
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

export function modelEntries(data: LlmHubData, activeModelId: string | null): LlmModelEntry[] {
  const providerMap = new Map(data.providers.map((p) => [p.id, p]))
  return data.models.map((m) =>
    toModelEntry(m, m.id === activeModelId, providerMap.get(m.providerId)),
  )
}

export function toModelEntry(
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
