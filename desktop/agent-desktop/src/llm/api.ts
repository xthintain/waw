import type {
  AddModelInput,
  DesktopLlmHub,
  DesktopModel,
  DesktopProvider,
  InstallCustomInput,
  InstallFromPresetInput,
  ModelCapabilities,
  ReasoningDialect,
  ReasoningEffort,
  UpdateModelInput,
  UpdateProviderInput,
} from './types'

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') || '/api'

type HubSnapshot = {
  providers: Array<{
    id: string
    name: string
    presetId?: string
    baseUrl: string
    wireFormat: DesktopProvider['wireFormat']
    authStrategy: DesktopProvider['authStrategy']
    temperature?: number
    websiteUrl?: string
    category?: string
    hasApiKey: boolean
    apiKeyMasked?: string
    createdAt: string
    updatedAt: string
  }>
  models: Array<{
    id: string
    providerId: string
    modelId: string
    label?: string
    active: boolean
    enabled?: boolean
    capabilities?: Partial<ModelCapabilities>
    contextTokens: number
    compressThresholdTokens: number
    maxOutputTokens?: number
    reasoningEnabled?: boolean
    reasoningDialect?: string
    supportedReasoningEfforts: ReasoningEffort[]
    defaultReasoningEffort: ReasoningEffort
    reasoningEffortMap?: Partial<Record<string, string>>
    createdAt: string
    updatedAt: string
  }>
  activeModelId: string | null
}

function authHeaders(): HeadersInit {
  try {
    const raw = localStorage.getItem('waw.auth')
    if (!raw) return { 'Content-Type': 'application/json' }
    const parsed = JSON.parse(raw) as { token?: string }
    if (!parsed.token) return { 'Content-Type': 'application/json' }
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${parsed.token}`,
    }
  } catch {
    return { 'Content-Type': 'application/json' }
  }
}

function formatErrorBody(text: string, status: number): string {
  if (!text.trim()) return `HTTP ${status}`
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message
    if (Array.isArray(parsed.message)) {
      const parts = parsed.message.filter((item): item is string => typeof item === 'string')
      if (parts.length > 0) return parts.join('; ')
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error
  } catch {
    // raw text
  }
  return text
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/llm-hub${path}`, {
    ...init,
    headers: { ...authHeaders(), ...(init?.headers ?? {}) },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(formatErrorBody(text, res.status))
  }
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export function snapshotFromRemote(snap: HubSnapshot): DesktopLlmHub {
  return {
    version: 1,
    activeModelId: snap.activeModelId,
    providers: snap.providers.map((p): DesktopProvider => ({
      id: p.id,
      name: p.name,
      presetId: p.presetId,
      baseUrl: p.baseUrl,
      apiKey: p.hasApiKey ? '••••' : '',
      wireFormat: p.wireFormat,
      authStrategy: p.authStrategy,
      ...(typeof p.temperature === 'number' && Number.isFinite(p.temperature)
        ? { temperature: p.temperature }
        : {}),
      websiteUrl: p.websiteUrl,
      category: p.category,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
    models: snap.models.map((m): DesktopModel => ({
      id: m.id,
      providerId: m.providerId,
      modelId: m.modelId,
      label: m.label?.trim() || m.modelId,
      enabled: m.enabled !== false,
      capabilities: {
        chat: m.capabilities?.chat !== false,
        vision: m.capabilities?.vision !== false,
        imageGeneration: m.capabilities?.imageGeneration !== false,
      },
      contextTokens: m.contextTokens,
      compressThresholdTokens: m.compressThresholdTokens,
      maxOutputTokens: m.maxOutputTokens ?? 65536,
      reasoningEnabled: m.reasoningEnabled !== false,
      reasoningDialect: (m.reasoningDialect as ReasoningDialect) || 'auto',
      supportedReasoningEfforts: m.supportedReasoningEfforts,
      defaultReasoningEffort: m.defaultReasoningEffort,
      reasoningEffortMap: m.reasoningEffortMap ?? {},
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    })),
  }
}

export async function fetchHubSnapshot(): Promise<DesktopLlmHub> {
  const snap = await request<HubSnapshot>('')
  return snapshotFromRemote(snap)
}

export async function apiInstallFromPreset(input: InstallFromPresetInput) {
  return request<{ provider: unknown; model: unknown }>('/from-preset', {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export async function apiInstallCustom(input: InstallCustomInput) {
  return request('/providers', { method: 'POST', body: JSON.stringify(input) })
}

export async function apiUpdateProvider(id: string, patch: UpdateProviderInput) {
  return request(`/providers/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function apiRemoveProvider(id: string) {
  return request(`/providers/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function apiAddModel(input: AddModelInput) {
  return request('/models', { method: 'POST', body: JSON.stringify(input) })
}

export async function apiUpdateModel(id: string, patch: UpdateModelInput) {
  return request(`/models/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export async function apiActivateModel(id: string) {
  return request(`/models/${encodeURIComponent(id)}/activate`, { method: 'POST' })
}

export async function apiRemoveModel(id: string) {
  return request(`/models/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export type ProbeChatResult = {
  ok: boolean
  status: 'healthy' | 'unreachable'
  modelId: string
  hubModelId: string
  latencyMs: number
  preview?: string
  detail?: string
  disabled?: boolean
}

export type ProbeChatBatchResult = {
  results: ProbeChatResult[]
  disabledIds: string[]
}

export type RemoteModelsResult = {
  ok: boolean
  models: Array<{ id: string; ownedBy?: string }>
  latencyMs: number
  endpoint: string
  error?: string
}

/** 批量 mini-chat 探活（失败模型由服务端自动禁用） */
export async function apiProbeAllModelsChat(): Promise<ProbeChatBatchResult> {
  return request('/models/probe-chat', { method: 'POST' })
}

export async function apiProbeModelChat(id: string): Promise<ProbeChatResult> {
  return request(`/models/${encodeURIComponent(id)}/probe-chat`, { method: 'POST' })
}

/** 拉取上游 OpenAI 兼容 GET /models 列表 */
export async function apiProbeProviderModels(providerId: string): Promise<RemoteModelsResult> {
  return request(`/providers/${encodeURIComponent(providerId)}/models/remote`, {
    method: 'POST',
  })
}

export async function probeHubAvailable(): Promise<boolean> {
  try {
    await fetchHubSnapshot()
    return true
  } catch {
    return false
  }
}
