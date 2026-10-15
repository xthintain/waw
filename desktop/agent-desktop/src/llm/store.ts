import { useEffect, useState } from 'react'
import {
  apiActivateModel,
  apiAddModel,
  apiInstallCustom,
  apiInstallFromPreset,
  apiRemoveModel,
  apiRemoveProvider,
  apiUpdateModel,
  apiUpdateProvider,
  fetchHubSnapshot,
} from './api'
import { ensureDesktopAuth } from './auth'
import { inferModelConfigDefaults } from './defaults'
import { getPresetById } from './presets'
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
import { DEFAULT_MODEL_CAPABILITIES } from './types'

const STORAGE_KEY = 'waw:desktop:llm-hub'
const listeners = new Set<() => void>()
const DIALECTS = new Set<ReasoningDialect>([
  'auto',
  'openai_chat',
  'openai_chat_deepseek',
  'openai_chat_sglang',
  'openai_responses',
  'anthropic_claude',
  'anthropic_deepseek',
  'noop',
])

export type HubSyncStatus = 'idle' | 'syncing' | 'remote' | 'local'

let syncStatus: HubSyncStatus = 'idle'
let remoteAvailable = false

function emptyHub(): DesktopLlmHub {
  return { version: 1, providers: [], models: [], activeModelId: null }
}

function now(): string {
  return new Date().toISOString()
}

function id(): string {
  return crypto.randomUUID()
}

function emit() {
  for (const listener of listeners) listener()
}

function clampPositive(value: unknown, fallback: number, min: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < min) return fallback
  return Math.floor(n)
}

function normalizeCapabilities(raw?: Partial<ModelCapabilities> | null): ModelCapabilities {
  return {
    chat: raw?.chat !== false,
    vision: raw?.vision !== false,
    imageGeneration: raw?.imageGeneration !== false,
  }
}

function normalizeModel(
  raw: Partial<DesktopModel> & { id: string; providerId: string },
): DesktopModel {
  const modelId = (raw.modelId ?? '').trim() || 'model'
  const defaults = inferModelConfigDefaults({
    modelId,
    wireFormat: undefined,
  })
  const dialect =
    raw.reasoningDialect && DIALECTS.has(raw.reasoningDialect)
      ? raw.reasoningDialect
      : defaults.reasoningDialect
  const effortSet = new Set<ReasoningEffort>([
    'off',
    'none',
    'minimal',
    'low',
    'medium',
    'high',
    'xhigh',
    'max',
  ])
  const supported = Array.isArray(raw.supportedReasoningEfforts)
    ? (raw.supportedReasoningEfforts.filter((item) =>
        effortSet.has(item as ReasoningEffort),
      ) as ReasoningEffort[])
    : defaults.supportedReasoningEfforts
  const efforts = supported.length > 0 ? supported : (['off'] as ReasoningEffort[])
  const map =
    raw.reasoningEffortMap && typeof raw.reasoningEffortMap === 'object'
      ? raw.reasoningEffortMap
      : {}
  return {
    id: raw.id,
    providerId: raw.providerId,
    modelId,
    label: (raw.label ?? '').trim() || modelId,
    enabled: raw.enabled !== false,
    capabilities: normalizeCapabilities(raw.capabilities),
    contextTokens: clampPositive(raw.contextTokens, defaults.contextTokens, 1024),
    compressThresholdTokens: clampPositive(
      raw.compressThresholdTokens,
      defaults.compressThresholdTokens,
      512,
    ),
    maxOutputTokens: clampPositive(raw.maxOutputTokens, defaults.maxOutputTokens, 256),
    reasoningEnabled: raw.reasoningEnabled ?? defaults.reasoningEnabled,
    reasoningDialect: dialect,
    supportedReasoningEfforts: efforts,
    defaultReasoningEffort: efforts.includes(raw.defaultReasoningEffort as ReasoningEffort)
      ? (raw.defaultReasoningEffort as ReasoningEffort)
      : defaults.defaultReasoningEffort,
    reasoningEffortMap: map,
    createdAt: raw.createdAt ?? now(),
    updatedAt: raw.updatedAt ?? now(),
  }
}

function normalizeHub(parsed: DesktopLlmHub): DesktopLlmHub {
  return {
    version: 1,
    providers: Array.isArray(parsed.providers) ? parsed.providers : [],
    models: (Array.isArray(parsed.models) ? parsed.models : []).map((item) =>
      normalizeModel(item as Partial<DesktopModel> & { id: string; providerId: string }),
    ),
    activeModelId: parsed.activeModelId ?? null,
  }
}

function readRaw(): DesktopLlmHub {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return emptyHub()
    const parsed = JSON.parse(raw) as DesktopLlmHub
    if (
      parsed?.version !== 1 ||
      !Array.isArray(parsed.providers) ||
      !Array.isArray(parsed.models)
    ) {
      return emptyHub()
    }
    return normalizeHub(parsed)
  } catch {
    return emptyHub()
  }
}

let hub = typeof localStorage === 'undefined' ? emptyHub() : readRaw()

function write(next: DesktopLlmHub) {
  hub = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // quota / private mode — keep in-memory
  }
  emit()
}

function setSyncStatus(next: HubSyncStatus) {
  if (syncStatus === next) return
  syncStatus = next
  emit()
}

/** 未填 / 非法 → undefined（不注入 0.7 之类的默认值） */
function clampTemperature(value: number | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.min(2, Math.max(0, value))
}

function isMaskedKey(value: string | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  return !trimmed || trimmed === '••••' || trimmed.includes('••••')
}

function makeModel(
  providerId: string,
  modelId: string,
  opts: {
    label?: string
    enabled?: boolean
    capabilities?: Partial<ModelCapabilities>
    presetId?: string
    wireFormat?: DesktopProvider['wireFormat']
    contextTokens?: number
    compressThresholdTokens?: number
    maxOutputTokens?: number
    reasoningEnabled?: boolean
    reasoningDialect?: ReasoningDialect
    supportedReasoningEfforts?: DesktopModel['supportedReasoningEfforts']
    defaultReasoningEffort?: DesktopModel['defaultReasoningEffort']
    reasoningEffortMap?: DesktopModel['reasoningEffortMap']
  },
): DesktopModel {
  const defaults = inferModelConfigDefaults({
    presetId: opts.presetId,
    modelId,
    wireFormat: opts.wireFormat,
  })
  const stamp = now()
  return normalizeModel({
    id: id(),
    providerId,
    modelId,
    label: opts.label?.trim() || modelId,
    enabled: opts.enabled ?? true,
    capabilities: normalizeCapabilities(opts.capabilities ?? DEFAULT_MODEL_CAPABILITIES),
    contextTokens: opts.contextTokens ?? defaults.contextTokens,
    compressThresholdTokens: opts.compressThresholdTokens ?? defaults.compressThresholdTokens,
    maxOutputTokens: opts.maxOutputTokens ?? defaults.maxOutputTokens,
    reasoningEnabled: opts.reasoningEnabled ?? defaults.reasoningEnabled,
    reasoningDialect: opts.reasoningDialect ?? defaults.reasoningDialect,
    supportedReasoningEfforts: opts.supportedReasoningEfforts ?? defaults.supportedReasoningEfforts,
    defaultReasoningEffort: opts.defaultReasoningEffort ?? defaults.defaultReasoningEffort,
    reasoningEffortMap: opts.reasoningEffortMap ?? {},
    createdAt: stamp,
    updatedAt: stamp,
  })
}

async function refreshFromRemote(): Promise<boolean> {
  try {
    const snap = await fetchHubSnapshot()
    write(normalizeHub(snap))
    remoteAvailable = true
    setSyncStatus('remote')
    return true
  } catch {
    remoteAvailable = false
    setSyncStatus('local')
    return false
  }
}

export function getLlmHub(): DesktopLlmHub {
  return hub
}

export function getHubSyncStatus(): HubSyncStatus {
  return syncStatus
}

export function subscribeLlmHub(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useLlmHub(): DesktopLlmHub {
  const [snapshot, setSnapshot] = useState(hub)
  useEffect(() => subscribeLlmHub(() => setSnapshot(getLlmHub())), [])
  return snapshot
}

let syncPromise: Promise<HubSyncStatus> | null = null

/** 启动时鉴权并拉 Hub；远端成功则走 DB，否则本地。 */
export function syncLlmHubFromRemote(): Promise<HubSyncStatus> {
  if (syncPromise) return syncPromise
  setSyncStatus('syncing')
  syncPromise = (async () => {
    await ensureDesktopAuth()
    const ok = await refreshFromRemote()
    return ok ? 'remote' : 'local'
  })()
  return syncPromise
}

/** 强制再拉一次快照（探活后刷新 enabled 状态）。 */
export async function refreshLlmHubSnapshot(): Promise<boolean> {
  await ensureDesktopAuth()
  return refreshFromRemote()
}

type MutateResult = { ok: boolean; reason?: string }

async function withRemoteOrLocal(
  remote: () => Promise<void>,
  local: () => MutateResult,
): Promise<MutateResult> {
  await syncLlmHubFromRemote()
  if (remoteAvailable) {
    try {
      await remote()
      await refreshFromRemote()
      return { ok: true }
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : '远端保存失败' }
    }
  }
  return local()
}

export async function installFromPreset(input: InstallFromPresetInput): Promise<{
  ok: boolean
  reason?: string
  provider?: DesktopProvider
  model?: DesktopModel
}> {
  const preset = getPresetById(input.presetId)
  if (!preset) return { ok: false, reason: '未知预设' }
  const baseUrl = (input.baseUrl ?? preset.baseUrl).trim()
  if (preset.requiresBaseUrl && !input.baseUrl?.trim()) {
    return { ok: false, reason: '自托管预设必须填写 Base URL' }
  }
  if (!baseUrl) return { ok: false, reason: 'Base URL 不能为空' }

  const remoteResult = await withRemoteOrLocal(
    async () => {
      await apiInstallFromPreset({
        presetId: input.presetId,
        apiKey: input.apiKey,
        name: input.name,
        baseUrl: input.baseUrl,
        modelId: input.modelId,
        temperature: input.temperature,
      })
    },
    () => {
      const stamp = now()
      const temperature = clampTemperature(input.temperature)
      const provider: DesktopProvider = {
        id: id(),
        name: (input.name ?? preset.name).trim() || preset.name,
        presetId: preset.id,
        baseUrl,
        apiKey: input.apiKey?.trim() ?? '',
        wireFormat: preset.wireFormat,
        authStrategy: preset.authStrategy,
        ...(temperature !== undefined ? { temperature } : {}),
        websiteUrl: preset.websiteUrl,
        category: preset.category,
        createdAt: stamp,
        updatedAt: stamp,
      }
      const model = makeModel(provider.id, (input.modelId ?? preset.defaultModel).trim(), {
        presetId: preset.id,
        wireFormat: preset.wireFormat,
      })
      write({
        ...hub,
        providers: [...hub.providers, provider],
        models: [...hub.models, model],
        activeModelId: hub.activeModelId ?? model.id,
      })
      return { ok: true }
    },
  )
  if (!remoteResult.ok) return remoteResult
  const provider =
    hub.providers.find((item) => item.presetId === input.presetId) ??
    hub.providers[hub.providers.length - 1]
  const model = provider ? hub.models.find((item) => item.providerId === provider.id) : undefined
  return { ok: true, provider, model }
}

export async function installCustom(input: InstallCustomInput): Promise<{
  ok: boolean
  reason?: string
  provider?: DesktopProvider
  model?: DesktopModel
}> {
  const name = input.name.trim()
  const baseUrl = input.baseUrl.trim()
  if (!name) return { ok: false, reason: '名称不能为空' }
  if (!baseUrl) return { ok: false, reason: 'Base URL 不能为空' }

  const result = await withRemoteOrLocal(
    async () => {
      await apiInstallCustom(input)
    },
    () => {
      const stamp = now()
      const temperature = clampTemperature(input.temperature)
      const provider: DesktopProvider = {
        id: id(),
        name,
        baseUrl,
        apiKey: input.apiKey?.trim() ?? '',
        wireFormat: input.wireFormat,
        authStrategy: input.authStrategy,
        ...(temperature !== undefined ? { temperature } : {}),
        category: 'custom',
        createdAt: stamp,
        updatedAt: stamp,
      }
      const models = [...hub.models]
      let model: DesktopModel | undefined
      const initial = input.initialModelId?.trim()
      if (initial) {
        model = makeModel(provider.id, initial, { wireFormat: input.wireFormat })
        models.push(model)
      }
      write({
        ...hub,
        providers: [...hub.providers, provider],
        models,
        activeModelId: hub.activeModelId ?? model?.id ?? null,
      })
      return { ok: true }
    },
  )
  if (!result.ok) return result
  const provider = hub.providers.find((item) => item.name === name && item.baseUrl === baseUrl)
  const model = provider ? hub.models.find((item) => item.providerId === provider.id) : undefined
  return { ok: true, provider, model }
}

export async function updateProvider(
  providerId: string,
  patch: UpdateProviderInput,
): Promise<MutateResult> {
  const index = hub.providers.findIndex((item) => item.id === providerId)
  if (index < 0) return { ok: false, reason: '供应商不存在' }

  const remotePatch: UpdateProviderInput = { ...patch }
  if (isMaskedKey(patch.apiKey)) delete remotePatch.apiKey

  return withRemoteOrLocal(
    async () => {
      await apiUpdateProvider(providerId, remotePatch)
    },
    () => {
      const current = hub.providers[index]
      const next: DesktopProvider = {
        ...current,
        name: patch.name?.trim() || current.name,
        baseUrl: patch.baseUrl?.trim() || current.baseUrl,
        apiKey:
          patch.apiKey !== undefined && !isMaskedKey(patch.apiKey) ? patch.apiKey : current.apiKey,
        wireFormat: patch.wireFormat ?? current.wireFormat,
        authStrategy: patch.authStrategy ?? current.authStrategy,
        temperature:
          patch.temperature === null
            ? undefined
            : patch.temperature !== undefined
              ? clampTemperature(patch.temperature)
              : current.temperature,
        updatedAt: now(),
      }
      if (next.temperature === undefined) delete next.temperature
      const providers = [...hub.providers]
      providers[index] = next
      write({ ...hub, providers })
      return { ok: true }
    },
  )
}

export async function removeProvider(providerId: string): Promise<MutateResult> {
  if (!hub.providers.some((item) => item.id === providerId)) {
    return { ok: false, reason: '供应商不存在' }
  }
  return withRemoteOrLocal(
    async () => {
      await apiRemoveProvider(providerId)
    },
    () => {
      const models = hub.models.filter((item) => item.providerId !== providerId)
      const activeGone = hub.activeModelId
        ? !models.some((item) => item.id === hub.activeModelId)
        : false
      write({
        ...hub,
        providers: hub.providers.filter((item) => item.id !== providerId),
        models,
        activeModelId: activeGone ? (models[0]?.id ?? null) : hub.activeModelId,
      })
      return { ok: true }
    },
  )
}

export async function addModel(
  input: AddModelInput,
): Promise<{ ok: boolean; reason?: string; model?: DesktopModel }> {
  const provider = hub.providers.find((item) => item.id === input.providerId)
  if (!provider) return { ok: false, reason: '供应商不存在' }
  const modelId = input.modelId.trim()
  if (!modelId) return { ok: false, reason: '模型 ID 不能为空' }
  if (hub.models.some((item) => item.providerId === provider.id && item.modelId === modelId)) {
    return { ok: false, reason: '该供应商下已有同名模型' }
  }

  const result = await withRemoteOrLocal(
    async () => {
      await apiAddModel(input)
    },
    () => {
      const model = makeModel(provider.id, modelId, {
        label: input.label,
        enabled: input.enabled,
        capabilities: input.capabilities,
        presetId: provider.presetId,
        wireFormat: provider.wireFormat,
        contextTokens: input.contextTokens,
        compressThresholdTokens: input.compressThresholdTokens,
        maxOutputTokens: input.maxOutputTokens,
        reasoningEnabled: input.reasoningEnabled,
        reasoningDialect: input.reasoningDialect,
        supportedReasoningEfforts: input.supportedReasoningEfforts,
        defaultReasoningEffort: input.defaultReasoningEffort,
        reasoningEffortMap: input.reasoningEffortMap,
      })
      write({
        ...hub,
        models: [...hub.models, model],
        activeModelId: hub.activeModelId ?? model.id,
      })
      return { ok: true }
    },
  )
  if (!result.ok) return result
  const model = hub.models.find(
    (item) => item.providerId === provider.id && item.modelId === modelId,
  )
  return { ok: true, model }
}

export async function updateModel(modelId: string, patch: UpdateModelInput): Promise<MutateResult> {
  const index = hub.models.findIndex((item) => item.id === modelId)
  if (index < 0) return { ok: false, reason: '模型不存在' }
  const current = hub.models[index]
  const nextModelId = patch.modelId?.trim() || current.modelId
  if (
    nextModelId !== current.modelId &&
    hub.models.some(
      (item) =>
        item.id !== current.id &&
        item.providerId === current.providerId &&
        item.modelId === nextModelId,
    )
  ) {
    return { ok: false, reason: '该供应商下已有同名请求模型 ID' }
  }

  return withRemoteOrLocal(
    async () => {
      await apiUpdateModel(modelId, patch)
    },
    () => {
      const next = normalizeModel({
        ...current,
        modelId: nextModelId,
        label: patch.label !== undefined ? patch.label.trim() || nextModelId : current.label,
        enabled: patch.enabled ?? current.enabled,
        capabilities:
          patch.capabilities !== undefined
            ? normalizeCapabilities({ ...current.capabilities, ...patch.capabilities })
            : current.capabilities,
        contextTokens: patch.contextTokens ?? current.contextTokens,
        compressThresholdTokens: patch.compressThresholdTokens ?? current.compressThresholdTokens,
        maxOutputTokens: patch.maxOutputTokens ?? current.maxOutputTokens,
        reasoningEnabled: patch.reasoningEnabled ?? current.reasoningEnabled,
        reasoningDialect: patch.reasoningDialect ?? current.reasoningDialect,
        supportedReasoningEfforts:
          patch.supportedReasoningEfforts ?? current.supportedReasoningEfforts,
        defaultReasoningEffort: patch.defaultReasoningEffort ?? current.defaultReasoningEffort,
        reasoningEffortMap: patch.reasoningEffortMap ?? current.reasoningEffortMap,
        updatedAt: now(),
      })
      const models = [...hub.models]
      models[index] = next
      write({ ...hub, models })
      return { ok: true }
    },
  )
}

export async function removeModel(modelId: string): Promise<MutateResult> {
  if (!hub.models.some((item) => item.id === modelId)) {
    return { ok: false, reason: '模型不存在' }
  }
  return withRemoteOrLocal(
    async () => {
      await apiRemoveModel(modelId)
    },
    () => {
      const models = hub.models.filter((item) => item.id !== modelId)
      write({
        ...hub,
        models,
        activeModelId: hub.activeModelId === modelId ? (models[0]?.id ?? null) : hub.activeModelId,
      })
      return { ok: true }
    },
  )
}

export async function activateModel(modelId: string): Promise<MutateResult> {
  if (!hub.models.some((item) => item.id === modelId)) {
    return { ok: false, reason: '模型不存在' }
  }
  return withRemoteOrLocal(
    async () => {
      await apiActivateModel(modelId)
    },
    () => {
      write({ ...hub, activeModelId: modelId })
      return { ok: true }
    },
  )
}

/**
 * When gateway Hub is empty but TUI host already has a live model, seed a local
 * provider+model so ModelPicker shows the runtime truth (not「无模型」).
 */
export function ensureHostModelInHub(input: {
  model: string
  baseUrl?: string
  providerId?: string
  providerLabel?: string
  contextTokens?: number
  wireFormat?: DesktopProvider['wireFormat']
}): string | null {
  const modelId = input.model.trim()
  if (!modelId) return null
  const existing = hub.models.find((m) => m.modelId === modelId || m.id === modelId)
  if (existing) {
    if (hub.activeModelId !== existing.id) {
      write({ ...hub, activeModelId: existing.id })
    }
    return existing.id
  }
  const providerId = input.providerId?.trim() || 'tui-host'
  let provider = hub.providers.find((p) => p.id === providerId)
  const stamp = now()
  if (!provider) {
    provider = {
      id: providerId,
      name: input.providerLabel?.trim() || 'TUI 运行时',
      baseUrl: input.baseUrl?.trim() || '',
      apiKey: '',
      wireFormat: input.wireFormat ?? 'openai_chat',
      authStrategy: 'bearer',
      createdAt: stamp,
      updatedAt: stamp,
    }
  } else if (input.baseUrl && !provider.baseUrl) {
    provider = { ...provider, baseUrl: input.baseUrl, updatedAt: stamp }
  }
  const model = makeModel(provider.id, modelId, {
    label: modelId,
    contextTokens: input.contextTokens,
    wireFormat: provider.wireFormat,
    reasoningEnabled: true,
  })
  write({
    ...hub,
    providers: [...hub.providers.filter((p) => p.id !== provider!.id), provider],
    models: [...hub.models, model],
    activeModelId: model.id,
  })
  return model.id
}

export function maskApiKey(apiKey: string): string {
  const key = apiKey.trim()
  if (!key) return '未配置'
  if (key === '••••' || key.includes('••••')) return key.length > 4 ? key : '••••'
  if (key.length <= 8) return '••••'
  return `${key.slice(0, 3)}••••${key.slice(-4)}`
}
