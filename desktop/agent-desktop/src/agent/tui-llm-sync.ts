/**
 * Bidirectional ModelPicker ↔ TUI host LLM settings.
 * Desktop hub remains the catalog UI; host is the runtime truth for the next run.
 */
import { activateModel, ensureHostModelInHub, getLlmHub, subscribeLlmHub } from '../llm/store'
import {
  isTuiHostConnected,
  probeTuiHost,
  subscribeTuiHost,
  tuiApplyLlm,
  tuiFetchLlm,
  tuiSetReasoning,
} from './tui-bridge'

let lastPushedModelId: string | null = null
let unsubHub: (() => void) | null = null
let unsubTui: (() => void) | null = null
let reasoningBootstrapped = false

async function pushActiveToHost(): Promise<void> {
  if (!(isTuiHostConnected() || (await probeTuiHost()))) return
  const hub = getLlmHub()
  const model = hub.models.find((m) => m.id === hub.activeModelId)
  if (!model) return
  if (model.id === lastPushedModelId) return
  const provider = hub.providers.find((p) => p.id === model.providerId)
  const result = await tuiApplyLlm({
    model: model.modelId,
    baseUrl: provider?.baseUrl,
    apiKey: provider?.apiKey && !provider.apiKey.includes('••••') ? provider.apiKey : undefined,
    wireFormat: provider?.wireFormat,
    contextTokens: model.contextTokens,
    persist: true,
  })
  if (result.ok) lastPushedModelId = model.id
}

async function pullHostIntoHub(): Promise<void> {
  const snap = await tuiFetchLlm()
  if (!snap?.model) return

  const activeProvider =
    snap.providers.find((p) => p.id === snap.activeProvider) ?? snap.providers[0]
  const seeded = ensureHostModelInHub({
    model: snap.model,
    baseUrl: activeProvider?.baseUrl,
    providerId: activeProvider?.id ?? 'tui-host',
    providerLabel: activeProvider?.label ?? 'TUI 运行时',
    contextTokens: snap.ctxCap > 0 ? snap.ctxCap : undefined,
  })
  if (seeded) lastPushedModelId = seeded

  // Thinking blocks only appear when TUI reasoning ≠ off (same as web hub effort).
  // Bootstrap once so desktop chat gets web-like thinking without manual /reasoning.
  if (!reasoningBootstrapped) {
    reasoningBootstrapped = true
    const effort = (snap.reasoning || 'off').toLowerCase()
    if (effort === 'off' || effort === 'none') {
      void tuiSetReasoning('medium')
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
  unsubTui = subscribeTuiHost({
    onEvent: (event) => {
      if (event.type !== 'metrics') return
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
  unsubHub = null
  unsubTui = null
}
