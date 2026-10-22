/**
 * Bidirectional ModelPicker ↔ TUI host LLM settings.
 * Desktop hub remains the catalog UI; host is the runtime truth for the next run.
 */
import { toReasoningEffort } from '../llm/reasoning'
import { activateModel, ensureHostModelInHub, getLlmHub, subscribeLlmHub } from '../llm/store'
import { getAppSettings, subscribeAppSettings } from '../settings/app-settings'
import {
  isTuiHostConnected,
  probeTuiHost,
  subscribeTuiHost,
  tuiApplyLlm,
  tuiFetchLlm,
  tuiSetReasoning,
} from './tui-bridge'

let lastPushedModelId: string | null = null
let lastPushedCompactKey: string | null = null
let unsubHub: (() => void) | null = null
let unsubTui: (() => void) | null = null
let unsubApp: (() => void) | null = null
let reasoningBootstrapped = false
let lastPushedReasoning: string | null = null

async function pushActiveToHost(): Promise<void> {
  if (!(isTuiHostConnected() || (await probeTuiHost()))) return
  const hub = getLlmHub()
  const model = hub.models.find((m) => m.id === hub.activeModelId)
  if (!model) return
  // Desktop stores an absolute token trigger; host wants a fraction of the cap.
  const compactThreshold =
    model.contextTokens > 0
      ? Math.min(0.85, Math.max(0.1, model.compressThresholdTokens / model.contextTokens))
      : undefined
  const compactKey = `${model.id}:${model.contextTokens}:${model.compressThresholdTokens}`
  if (model.id === lastPushedModelId && compactKey === lastPushedCompactKey) return
  const provider = hub.providers.find((p) => p.id === model.providerId)
  // The hub may hold a display placeholder instead of the real key (models the
  // host seeded, or values typed as `sk-xxx`). Pushing those back would wipe the
  // key the host already has and make the next run 401 — omit them instead.
  const rawKey = provider?.apiKey?.trim() ?? ''
  const placeholderKey = !rawKey || rawKey.includes('••••') || /^sk-x{3,}$/i.test(rawKey)
  const result = await tuiApplyLlm({
    model: model.modelId,
    baseUrl: provider?.baseUrl,
    apiKey: placeholderKey ? undefined : rawKey,
    wireFormat: provider?.wireFormat,
    contextTokens: model.contextTokens,
    compactThreshold,
    persist: true,
  })
  if (result.ok) {
    lastPushedModelId = model.id
    lastPushedCompactKey = compactKey
  }
}

async function pullHostIntoHub(): Promise<void> {
  const snap = await tuiFetchLlm()
  if (!snap?.model) return

  const activeProvider =
    snap.providers.find((p) => p.id === snap.activeProvider) ?? snap.providers[0]
  const ctxCap = snap.ctxCap > 0 ? snap.ctxCap : snap.contextTokens
  const hostThreshold =
    typeof snap.compactThreshold === 'number' && Number.isFinite(snap.compactThreshold)
      ? Math.min(0.85, Math.max(0.1, snap.compactThreshold))
      : 0.85
  const seeded = ensureHostModelInHub({
    model: snap.model,
    baseUrl: activeProvider?.baseUrl,
    providerId: activeProvider?.id ?? 'tui-host',
    providerLabel: activeProvider?.label ?? 'TUI 运行时',
    contextTokens: ctxCap,
    compressThresholdTokens: ctxCap && ctxCap > 0 ? Math.floor(ctxCap * hostThreshold) : undefined,
  })
  if (seeded) {
    lastPushedModelId = seeded
    // Pull wins over the next automatic push: the host is runtime truth.
    lastPushedCompactKey = `${seeded}:${ctxCap ?? 0}:${ctxCap ? Math.floor(ctxCap * hostThreshold) : 0}`
  }

  // Thinking blocks only appear when TUI reasoning ≠ off. Prefer the desktop
  // app-settings default (composer / 设置 → 通用) over leaving the host at off.
  if (!reasoningBootstrapped) {
    reasoningBootstrapped = true
    const desired = toReasoningEffort(getAppSettings().reasoning)
    const current = toReasoningEffort(snap.reasoning)
    if (desired !== current) {
      lastPushedReasoning = desired
      void tuiSetReasoning(desired)
    } else {
      lastPushedReasoning = current
    }
  }

  const hub = getLlmHub()
  const match = hub.models.find((m) => m.modelId === snap.model || m.id === snap.model)
  if (!match) return
  if (match.id === hub.activeModelId) {
    lastPushedModelId = match.id
    return
  }
  lastPushedModelId = match.id
  await activateModel(match.id)
}

/** Start syncing once TUI host is the runtime. */
export function startTuiLlmSync(): () => void {
  stopTuiLlmSync()
  void pullHostIntoHub().then(() => pushActiveToHost())
  unsubHub = subscribeLlmHub(() => {
    void pushActiveToHost()
  })
  // Settings → 通用「推理强度默认值」also drives the live host (composer mirrors it).
  unsubApp = subscribeAppSettings(() => {
    const next = toReasoningEffort(getAppSettings().reasoning)
    if (next === lastPushedReasoning) return
    lastPushedReasoning = next
    void tuiSetReasoning(next)
  })
  unsubTui = subscribeTuiHost({
    onEvent: (event) => {
      if (event.type !== 'metrics') return
      const reasoning = event.metrics.reasoning
      if (typeof reasoning === 'string') lastPushedReasoning = toReasoningEffort(reasoning)
      const model = typeof event.metrics.model === 'string' ? event.metrics.model : null
      if (!model) return
      ensureHostModelInHub({ model })
      const hub = getLlmHub()
      const match = hub.models.find((m) => m.modelId === model)
      if (!match || match.id === hub.activeModelId) return
      lastPushedModelId = match.id
      void activateModel(match.id)
    },
    onStatus: (connected) => {
      if (connected) void pullHostIntoHub().then(() => pushActiveToHost())
    },
  })
  return stopTuiLlmSync
}

export function stopTuiLlmSync(): void {
  unsubHub?.()
  unsubTui?.()
  unsubApp?.()
  unsubHub = null
  unsubTui = null
  unsubApp = null
}
