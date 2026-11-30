import { useEffect, useState } from 'react'
import { inferModelConfigDefaults } from './defaults'
import { getPresetById } from './presets'
import { REASONING_EFFORT_SET } from './reasoning'
import type {
  AddModelInput,
  DesktopLlmHub,
  DesktopModel,
  DesktopProvider,
  InstallCustomInput,
  InstallFromPresetInput,
  ModelCapabilities,
  ModelOrigin,
  ReasoningDialect,
  ReasoningEffort,
  UpdateModelInput,
  UpdateProviderInput,
} from './types'
import { DEFAULT_MODEL_CAPABILITIES } from './types'
import { pushNotice } from '../lib/app-notice'
import { readHostState, writeHostState } from '../lib/host-state'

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

function normalizeOrder(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.floor(n)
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
  const supported = Array.isArray(raw.supportedReasoningEfforts)
    ? (raw.supportedReasoningEfforts.filter((item) =>
        REASONING_EFFORT_SET.has(item as string),
      ) as ReasoningEffort[])
    : defaults.supportedReasoningEfforts
  const efforts = supported.length > 0 ? supported : (['off'] as ReasoningEffort[])
  const map =
    raw.reasoningEffortMap && typeof raw.reasoningEffortMap === 'object'
      ? raw.reasoningEffortMap
      : {}
  const contextTokens = clampPositive(raw.contextTokens, defaults.contextTokens, 1024)
  return {
    id: raw.id,
    providerId: raw.providerId,
    modelId,
    label: (raw.label ?? '').trim() || modelId,
    enabled: raw.enabled !== false,
    order: normalizeOrder(raw.order),
    // 老数据没有 origin：同步进来的（历史行为）与手动加的无法区分，一律按
    // upstream 处理，让第一次「从上游同步」能把真正失效的条目清掉；用户手动
    // 添加/编辑过的模型在 addModel/updateModel 里会被标成 manual。
    origin: raw.origin === 'manual' ? 'manual' : 'upstream',
    capabilities: normalizeCapabilities(raw.capabilities),
    contextTokens,
    compressThresholdTokens: Math.min(
      contextTokens,
      clampPositive(raw.compressThresholdTokens, defaults.compressThresholdTokens, 512),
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
  const providers = Array.isArray(parsed.providers) ? parsed.providers : []
  const models = (Array.isArray(parsed.models) ? parsed.models : []).map((item) =>
    normalizeModel(item as Partial<DesktopModel> & { id: string; providerId: string }),
  )
  return {
    version: 1,
    providers,
    // 老数据没有 order：按它在文件里的位置补一个，等于把当时的列表顺序固定下来。
    models: assignMissingOrder(models),
    activeModelId: parsed.activeModelId ?? null,
  }
}

/**
 * 同一提供商内，order 有重复或全为 0 时按当前位置重排。
 *
 * 只修「说不清顺序」的那些行，已经有明确 order 的保持不动——升级一次不该把
 * 用户调好的顺序打乱。
 */
function assignMissingOrder(models: DesktopModel[]): DesktopModel[] {
  const byProvider = new Map<string, DesktopModel[]>()
  for (const model of models) {
    const list = byProvider.get(model.providerId) ?? []
    list.push(model)
    byProvider.set(model.providerId, list)
  }
  const orderById = new Map<string, number>()
  for (const list of byProvider.values()) {
    const seen = new Set<number>()
    let needsRepair = false
    for (const model of list) {
      if (seen.has(model.order)) {
        needsRepair = true
        break
      }
      seen.add(model.order)
    }
    list.forEach((model, index) => {
      orderById.set(model.id, needsRepair ? index : model.order)
    })
  }
  return models.map((model) => {
    const order = orderById.get(model.id) ?? model.order
    return order === model.order ? model : { ...model, order }
  })
}

/** 该提供商下一个可用的启用顺序。 */
export function nextModelOrder(hub: DesktopLlmHub, providerId: string): number {
  const orders = hub.models
    .filter((item) => item.providerId === providerId)
    // 老数据 / 手工构造的条目可能没有 order；按 0 处理，否则 Math.max 得 NaN。
    .map((item) => normalizeOrder(item.order))
  return orders.length === 0 ? 0 : Math.max(...orders) + 1
}

function readRaw(): DesktopLlmHub {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(STORAGE_KEY)
  } catch {
    return emptyHub()
  }
  if (!raw) return emptyHub()
  try {
    const parsed = JSON.parse(raw) as DesktopLlmHub
    if (
      parsed?.version !== 1 ||
      !Array.isArray(parsed.providers) ||
      !Array.isArray(parsed.models)
    ) {
      backupCorrupt(raw)
      return emptyHub()
    }
    return normalizeHub(parsed)
  } catch {
    // Keep the bytes under a side key before the first write replaces them:
    // a provider list with API keys is not recoverable by hand from a notice.
    backupCorrupt(raw)
    return emptyHub()
  }
}

function backupCorrupt(raw: string): void {
  try {
    localStorage.setItem(`${STORAGE_KEY}.corrupt.${Date.now()}`, raw)
  } catch {
    /* nothing else we can do */
  }
  pushNotice('storage-corrupt', '模型目录数据损坏，已备份旧数据并重置为空目录。')
}

let hub = typeof localStorage === 'undefined' ? emptyHub() : readRaw()

/**
 * Adopt the host's copy of the catalog.
 *
 * The host's `meta.sqlite` is the durable source of truth (it survives clearing
 * site data, an origin change or a shell reinstall). On the first run after
 * this migration the host has nothing, so push what localStorage holds. When
 * neither exists, do nothing — an empty hub is a valid new install.
 */
export async function hydrateLlmHubFromHost(): Promise<void> {
  const fromHost = await readHostState<DesktopLlmHub>(STORAGE_KEY)
  if (
    fromHost &&
    fromHost.version === 1 &&
    Array.isArray(fromHost.providers) &&
    Array.isArray(fromHost.models)
  ) {
    hub = normalizeHub(fromHost)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(hub))
    } catch {
      /* the host is now the durable copy */
    }
    emit()
    return
  }
  if (hub.providers.length > 0 || hub.models.length > 0) {
    void writeHostState(STORAGE_KEY, hub)
  }
}

function write(next: DesktopLlmHub) {
  hub = next
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Quota or private mode: the in-memory value still works for this session,
    // but the user must know their keys/model catalog will not survive a
    // restart. Silently keeping it made "saved" settings disappear later.
    pushNotice('storage', '本地存储写入失败：设置可能不会保留，请检查磁盘空间或隐私模式。')
  }
  // Mirror to the host as well: localStorage is a cache, not the record.
  void writeHostState(STORAGE_KEY, next)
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
    /** 同一提供商内的启用顺序；省略时排到末尾 */
    order?: number
    /** 省略时按 manual 处理（手动添加/预设安装） */
    origin?: ModelOrigin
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
    // 省略时排到该提供商末尾：新建的行不该和已有的第 0 号撞在一起，
    // 否则「先启用的在前」在第一次安装后就不成立了。
    order: opts.order ?? nextModelOrder(hub, providerId),
    origin: opts.origin ?? 'manual',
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

export function getLlmHub(): DesktopLlmHub {
  return hub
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

type MutateResult = { ok: boolean; reason?: string }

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

  // Create outside a closure and return THESE objects: looking the provider up
  // again by presetId/name picks the wrong row once the same preset is added
  // twice, which would make a following auto-import target an existing provider.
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
  return { ok: true, provider, model }
}

export async function updateProvider(
  providerId: string,
  patch: UpdateProviderInput,
): Promise<MutateResult> {
  const index = hub.providers.findIndex((item) => item.id === providerId)
  if (index < 0) return { ok: false, reason: '供应商不存在' }

  return (() => {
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
  })()
}

export async function removeProvider(providerId: string): Promise<MutateResult> {
  if (!hub.providers.some((item) => item.id === providerId)) {
    return { ok: false, reason: '供应商不存在' }
  }
  return (() => {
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
  })()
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

  const result = await (() => {
    const model = makeModel(provider.id, modelId, {
      label: input.label,
      enabled: input.enabled,
      order: input.order ?? nextModelOrder(hub, provider.id),
      // 手动添加的模型上游列表里可能根本没有（别名、私有部署），同步时不能删。
      origin: input.origin ?? 'manual',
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
  })()
  if (!result.ok) return result
  const model = hub.models.find(
    (item) => item.providerId === provider.id && item.modelId === modelId,
  )
  return { ok: true, model }
}

export type ProviderImportPlan = {
  /** New models, ready to append in one write. */
  models: DesktopModel[]
  /** IDs that were actually added. */
  added: string[]
  /** IDs that already existed for this provider. */
  duplicated: string[]
  /**
   * 上游列表里已经没有、且来源是 upstream 的本地条目。
   *
   * 只清 upstream：手动添加的（别名 / 私有部署 / 网关别名）上游本来就查不到，
   * 清掉等于删用户配置。当前默认模型永不清理——同步不该让对话失去模型。
   */
  removed: string[]
}

/**
 * Compute the models an upstream listing would add, without touching storage.
 *
 * Auto-imported models start hidden: a provider can expose hundreds of models
 * and the chat picker must not drown in them. The one exception is handled by
 * `importModels` — a provider with no enabled model at all gets its first
 * import enabled so the conversation stays usable.
 */
export function planProviderImport(
  base: DesktopLlmHub,
  providerId: string,
  ids: string[],
  opts?: { enabled?: boolean },
): ProviderImportPlan {
  const provider = base.providers.find((item) => item.id === providerId)
  if (!provider) return { models: [], added: [], duplicated: [], removed: [] }

  const existing = new Set(
    base.models.filter((item) => item.providerId === providerId).map((item) => item.modelId),
  )
  const models: DesktopModel[] = []
  const duplicated: string[] = []
  const upstream = new Set(ids.map((raw) => raw.trim()).filter(Boolean))
  let order = nextModelOrder(base, providerId)

  for (const raw of ids) {
    const modelId = raw.trim()
    if (!modelId) continue
    if (existing.has(modelId)) {
      if (!duplicated.includes(modelId)) duplicated.push(modelId)
      continue
    }
    existing.add(modelId)
    models.push(
      makeModel(provider.id, modelId, {
        presetId: provider.presetId,
        wireFormat: provider.wireFormat,
        enabled: opts?.enabled ?? false,
        order: order++,
        origin: 'upstream',
      }),
    )
  }

  const removed = base.models
    .filter(
      (item) =>
        item.providerId === providerId &&
        item.origin === 'upstream' &&
        !upstream.has(item.modelId) &&
        item.id !== base.activeModelId,
    )
    .map((item) => item.id)

  return { models, added: models.map((item) => item.modelId), duplicated, removed }
}

/**
 * Import an upstream model listing in a single write.
 *
 * `addModel` persists once per model; importing an OpenRouter-sized catalog
 * through it would emit hundreds of times and rewrite localStorage as often.
 */
export async function importModels(
  providerId: string,
  ids: string[],
  opts?: { enabled?: boolean },
): Promise<{
  ok: boolean
  added: string[]
  duplicated: string[]
  removed: string[]
  reason?: string
}> {
  const provider = hub.providers.find((item) => item.id === providerId)
  if (!provider) {
    return { ok: false, added: [], duplicated: [], removed: [], reason: '供应商不存在' }
  }

  const plan = planProviderImport(hub, providerId, ids, opts)
  const removedSet = new Set(plan.removed)
  const kept =
    removedSet.size === 0 ? hub.models : hub.models.filter((item) => !removedSet.has(item.id))
  if (plan.models.length === 0 && removedSet.size === 0) {
    return { ok: true, added: [], duplicated: plan.duplicated, removed: [] }
  }

  // A provider with every model hidden would be selectable but unusable.
  const providerHasEnabled = kept.some((item) => item.providerId === providerId && item.enabled)
  const models =
    providerHasEnabled || plan.models.some((item) => item.enabled)
      ? plan.models
      : plan.models.map((item, index) => (index === 0 ? { ...item, enabled: true } : item))

  const nextActive =
    hub.activeModelId && !removedSet.has(hub.activeModelId)
      ? hub.activeModelId
      : (kept[0]?.id ?? models.find((item) => item.enabled)?.id ?? null)
  write({
    ...hub,
    models: [...kept, ...models],
    activeModelId: nextActive,
  })
  return { ok: true, added: plan.added, duplicated: plan.duplicated, removed: plan.removed }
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

  return (() => {
    const next = normalizeModel({
      ...current,
      modelId: nextModelId,
      label: patch.label !== undefined ? patch.label.trim() || nextModelId : current.label,
      enabled: patch.enabled ?? current.enabled,
      order: patch.order ?? current.order,
      // 改过请求 ID 的行已经不等于上游那条了（别名 / 网关别名），上游同步不该删它。
      origin: patch.modelId && nextModelId !== current.modelId ? 'manual' : current.origin,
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
  })()
}

/**
 * 按给定顺序重排某提供商的模型。
 *
 * 只写 `order`（0…n-1），不动 enabled、不动其它提供商：调用方传的是它刚刚
 * 展示给用户的那一份顺序，所以「上移 / 下移」就是所见即所得。
 */
export async function reorderModels(
  providerId: string,
  orderedIds: string[],
): Promise<MutateResult> {
  if (orderedIds.length === 0) return { ok: true }
  const wanted = new Set(orderedIds)
  if (!hub.models.some((item) => item.providerId === providerId && wanted.has(item.id))) {
    return { ok: true }
  }
  const stamp = now()
  const rank = new Map(orderedIds.map((id, index) => [id, index]))
  const models = hub.models.map((item) => {
    if (item.providerId !== providerId) return item
    const order = rank.get(item.id)
    // 不在这次顺序里的行（比如被搜索藏住的）排到末尾，保持它们彼此原有先后。
    if (order === undefined) return item
    return item.order === order ? item : { ...item, order, updatedAt: stamp }
  })
  write({ ...hub, models })
  return { ok: true }
}

/**
 * Batch enable/hide in one write.
 *
 * The model list exposes 全部启用 / 全部隐藏 over a filtered view; routing that
 * through `updateModel` would persist once per model (hundreds for an
 * OpenRouter-sized catalog).
 */
export async function setModelsEnabled(
  modelIds: string[],
  enabled: boolean,
): Promise<MutateResult> {
  const wanted = new Set(modelIds)
  if (!hub.models.some((item) => wanted.has(item.id))) return { ok: true }
  const stamp = now()
  // 新启用的行排到该提供商末尾：顺序是「用户启用它的先后」，不是文件里的位置。
  const nextByProvider = new Map<string, number>()
  for (const item of hub.models) {
    const current = nextByProvider.get(item.providerId) ?? 0
    nextByProvider.set(item.providerId, Math.max(current, item.order + 1))
  }
  const models = hub.models.map((item) =>
    wanted.has(item.id) && item.enabled !== enabled
      ? (() => {
          const order = enabled ? (nextByProvider.get(item.providerId) ?? 0) : item.order
          if (enabled) nextByProvider.set(item.providerId, order + 1)
          return { ...item, enabled, order, updatedAt: stamp }
        })()
      : item,
  )
  write({ ...hub, models })
  return { ok: true }
}

export async function removeModel(modelId: string): Promise<MutateResult> {
  if (!hub.models.some((item) => item.id === modelId)) {
    return { ok: false, reason: '模型不存在' }
  }
  return (() => {
    const models = hub.models.filter((item) => item.id !== modelId)
    write({
      ...hub,
      models,
      activeModelId: hub.activeModelId === modelId ? (models[0]?.id ?? null) : hub.activeModelId,
    })
    return { ok: true }
  })()
}

export async function activateModel(modelId: string): Promise<MutateResult> {
  if (!hub.models.some((item) => item.id === modelId)) {
    return { ok: false, reason: '模型不存在' }
  }
  return (() => {
    write({ ...hub, activeModelId: modelId })
    return { ok: true }
  })()
}

/** 本机目录里还没有 host 正在用的模型时，补一条，让选择器能看到它。 */
export function ensureHostModelInHub(input: {
  model: string
  baseUrl?: string
  providerId?: string
  providerLabel?: string
  contextTokens?: number
  compressThresholdTokens?: number
  wireFormat?: DesktopProvider['wireFormat']
  /**
   * When false, add the model if missing but do not move `activeModelId`.
   * A session that pinned another model must not be retargeted by a host pull.
   */
  activate?: boolean
}): string | null {
  const modelId = input.model.trim()
  if (!modelId) return null
  const activate = input.activate !== false
  const existing = hub.models.find((m) => m.modelId === modelId || m.id === modelId)
  if (existing) {
    if (activate && hub.activeModelId !== existing.id) {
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
    compressThresholdTokens: input.compressThresholdTokens,
    wireFormat: provider.wireFormat,
    reasoningEnabled: true,
  })
  write({
    ...hub,
    providers: [...hub.providers.filter((p) => p.id !== provider!.id), provider],
    models: [...hub.models, model],
    activeModelId: activate ? model.id : hub.activeModelId,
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
