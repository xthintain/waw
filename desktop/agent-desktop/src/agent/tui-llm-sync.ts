/**
 * Bidirectional ModelPicker ↔ TUI host LLM settings.
 * Desktop hub remains the catalog UI; host is the runtime truth for the next run.
 */
import { toReasoningEffort } from '../llm/reasoning'
import { getSessionModel } from '../llm/session-models'
import { getSessionReasoning } from '../llm/session-reasoning'
import { activateModel, ensureHostModelInHub, getLlmHub, subscribeLlmHub } from '../llm/store'
import type { DesktopProvider, ReasoningDialect, ReasoningEffort } from '../llm/types'
import { getAppSettings, subscribeAppSettings } from '../settings/app-settings'
import {
  isTuiHostConnected,
  probeTuiHost,
  subscribeTuiHost,
  tuiApplyLlm,
  tuiFetchLlm,
  tuiSetReasoning,
} from './tui-host-api'
import type { TuiRunTarget } from './tui-types'

/** cc-switch serves this prefix only on Anthropic Messages. Desktop cannot import llm-compat. */
const CCS_CLAUDE_ALIAS = /^ccs-claude-/

export type HostPushModel = {
  id: string
  modelId: string
  providerId: string
  contextTokens: number
  compressThresholdTokens: number
  /** 模型的推理方言；`auto` 由宿主按 wire + host 推断。 */
  reasoningDialect: ReasoningDialect
}

export type HostPushProvider = {
  id: string
  baseUrl: string
  apiKey: string
  wireFormat: string
}

export type HostLlmPatch = {
  model: string
  baseUrl?: string
  apiKey?: string
  wireFormat?: string
  provider?: string
  contextTokens: number
  compactThreshold?: number
  reasoningDialect?: string
  persist: true
}

/** Compared in memory. `apiKey` is never interpolated into a log line. */
export type HostPushStamp = {
  desktopModelId: string
  providerId: string
  baseUrl: string
  wireFormat: string
  contextTokens: number
  compressThresholdTokens: number
  reasoningDialect: string
  apiKey: string | undefined
}

export function wireForHostPush(modelId: string, wire: string | undefined): string | undefined {
  if (CCS_CLAUDE_ALIAS.test(modelId.trim())) {
    return wire === 'anthropic_messages' ? wire : 'anthropic_messages'
  }
  return wire
}

export function isPlaceholderApiKey(raw: string): boolean {
  const key = raw.trim()
  return !key || key.includes('••••') || /^sk-x{3,}$/i.test(key)
}

/** Session binding wins. A missing binding follows the hub pointer. */
export function selectPushModel<T extends { id: string }>(
  models: readonly T[],
  activeModelId: string | null,
  boundId: string | null,
): T | undefined {
  if (boundId) {
    const bound = models.find((m) => m.id === boundId)
    if (bound) return bound
  }
  if (!activeModelId) return undefined
  return models.find((m) => m.id === activeModelId)
}

export function buildHostLlmPatch(input: {
  model: HostPushModel
  provider: HostPushProvider | null
  knownProviderIds: readonly string[]
}): HostLlmPatch {
  const compactThreshold =
    input.model.contextTokens > 0
      ? Math.min(
          0.85,
          Math.max(0.1, input.model.compressThresholdTokens / input.model.contextTokens),
        )
      : undefined
  const wire = wireForHostPush(input.model.modelId, input.provider?.wireFormat)
  const rawKey = input.provider?.apiKey ?? ''
  const known = input.knownProviderIds.includes(input.model.providerId)
  return {
    model: input.model.modelId,
    ...(input.provider ? { baseUrl: input.provider.baseUrl } : {}),
    ...(isPlaceholderApiKey(rawKey) ? {} : { apiKey: rawKey.trim() }),
    ...(wire ? { wireFormat: wire } : {}),
    ...(known ? { provider: input.model.providerId } : {}),
    contextTokens: input.model.contextTokens,
    ...(compactThreshold !== undefined ? { compactThreshold } : {}),
    reasoningDialect: input.model.reasoningDialect,
    persist: true,
  }
}

export function hostPushStamp(input: {
  model: HostPushModel
  provider: HostPushProvider | null
  knownProviderIds: readonly string[]
}): HostPushStamp {
  const patch = buildHostLlmPatch(input)
  return {
    desktopModelId: input.model.id,
    providerId: input.model.providerId,
    baseUrl: patch.baseUrl ?? '',
    wireFormat: patch.wireFormat ?? '',
    contextTokens: input.model.contextTokens,
    compressThresholdTokens: input.model.compressThresholdTokens,
    reasoningDialect: input.model.reasoningDialect,
    apiKey: patch.apiKey,
  }
}

export function sameHostPush(a: HostPushStamp, b: HostPushStamp): boolean {
  return (
    a.desktopModelId === b.desktopModelId &&
    a.providerId === b.providerId &&
    a.baseUrl === b.baseUrl &&
    a.wireFormat === b.wireFormat &&
    a.contextTokens === b.contextTokens &&
    a.compressThresholdTokens === b.compressThresholdTokens &&
    a.reasoningDialect === b.reasoningDialect &&
    a.apiKey === b.apiKey
  )
}

function asWire(value: string | undefined): DesktopProvider['wireFormat'] | undefined {
  if (value === 'openai_chat' || value === 'anthropic_messages' || value === 'openai_responses') {
    return value
  }
  return undefined
}

let lastPush: HostPushStamp | null = null
let knownHostProviderIds: readonly string[] = []
let unsubHub: (() => void) | null = null
let unsubTui: (() => void) | null = null
let unsubApp: (() => void) | null = null
let reasoningBootstrapped = false
let lastPushedReasoning: string | null = null

/**
 * Reads the active conversation's explicit model binding (`DesktopModel.id`),
 * or null when it follows the global pointer.
 *
 * The host reports ITS current model, which belongs to whichever conversation
 * ran last. Without this, a reconnect or a metrics event would globally adopt
 * that model and silently retarget a conversation that has its own choice.
 */
let resolveSessionModel: (() => string | null) | null = null

export function setSessionModelResolver(fn: (() => string | null) | null): void {
  resolveSessionModel = fn
}

/**
 * Reads the active conversation's explicit reasoning binding, or null when it
 * follows the app-wide default. The host keeps an effort PER conversation, and
 * without this every conversation would inherit whichever one was set last.
 */
let resolveSessionReasoning: (() => ReasoningEffort | null) | null = null

export function setSessionReasoningResolver(fn: (() => ReasoningEffort | null) | null): void {
  resolveSessionReasoning = fn
}

/**
 * The conversation whose settings a sync is for.
 *
 * `/reasoning` is session-scoped on the host, so a push without an id would
 * retarget whichever conversation the host happens to hold active — usually
 * not the one the user just changed.
 */
let resolveActiveSession: (() => string | null) | null = null

export function setActiveSessionResolver(fn: (() => string | null) | null): void {
  resolveActiveSession = fn
}

/** Session binding wins; otherwise the app-wide default. */
export function desiredReasoning(): ReasoningEffort {
  return resolveSessionReasoning?.() ?? toReasoningEffort(getAppSettings().reasoning)
}

/** The effort a specific conversation intends, regardless of what is on screen. */
export function reasoningForSession(sessionId: string): ReasoningEffort {
  return getSessionReasoning(sessionId) ?? toReasoningEffort(getAppSettings().reasoning)
}

/** Dedupe key: effort is per conversation, so a global "last" would skip A after B. */
export function reasoningPushKey(sessionId: string | null, effort: ReasoningEffort): string {
  return `${sessionId ?? '*'}:${effort}`
}

/**
 * What the host process is running right now.
 *
 * Shown beside the composer as a drift mark: the pickers render this client's
 * intent, and without the runtime value there is no way to see that another
 * window (or a config edit) moved the host. Runs no longer depend on it — they
 * carry their own endpoint — but a silent divergence is still worth surfacing.
 */
export type HostLlmView = { model: string; reasoning: string }

let hostLlm: HostLlmView | null = null
const hostLlmSubs = new Set<() => void>()

export function getHostLlm(): HostLlmView | null {
  return hostLlm
}

export function subscribeHostLlm(cb: () => void): () => void {
  hostLlmSubs.add(cb)
  return () => hostLlmSubs.delete(cb)
}

function setHostLlm(next: HostLlmView | null): void {
  if (
    next === null
      ? hostLlm === null
      : hostLlm?.model === next.model && hostLlm?.reasoning === next.reasoning
  ) {
    return
  }
  hostLlm = next
  for (const cb of hostLlmSubs) cb()
}

/**
 * What one run should send: the conversation's model and endpoint, plus its
 * reasoning tier.
 *
 * Resolved exactly the way the `/llm` push resolves it (binding → hub pointer)
 * so the run and the composer cannot disagree. The endpoint is part of the
 * payload because `/llm` is process-wide: two connected windows push to it, and
 * the last push would otherwise decide where this run's model is sent.
 */
export function runTargetFor(sessionId: string): TuiRunTarget {
  const hub = getLlmHub()
  const model = selectPushModel(hub.models, hub.activeModelId, getSessionModel(sessionId))
  if (!model) return { reasoningEffort: reasoningForSession(sessionId) }
  const provider = hub.providers.find((p) => p.id === model.providerId) ?? null
  const wire = wireForHostPush(model.modelId, provider?.wireFormat)
  const apiKey = provider?.apiKey ?? ''
  return {
    model: model.modelId,
    ...(provider?.baseUrl ? { baseUrl: provider.baseUrl } : {}),
    ...(isPlaceholderApiKey(apiKey) ? {} : { apiKey: apiKey.trim() }),
    ...(wire ? { wireFormat: wire } : {}),
    reasoningEffort: reasoningForSession(sessionId),
    reasoningDialect: model.reasoningDialect,
  }
}

/**
 * Push a conversation's intended effort to the host and wait for it to land.
 *
 * Callers `await` this before starting a run and after switching conversations:
 * the run must not start on the previous conversation's tier. `sessionId`
 * targets a conversation other than the one on screen (the send path may
 * outlive a switch); omitted, it resolves the active one.
 */
export async function syncActiveReasoningToHost(
  effort?: ReasoningEffort,
  sessionId?: string,
): Promise<void> {
  const sid = sessionId ?? resolveActiveSession?.() ?? null
  const desired = effort ?? (sid ? reasoningForSession(sid) : desiredReasoning())
  const key = reasoningPushKey(sid, desired)
  if (key === lastPushedReasoning) return
  // Record the stamp only once the host accepted it. Marking it first meant a
  // failed push (host restarting, a 409) silenced every retry until the user
  // touched the picker again.
  if (await tuiSetReasoning(desired, sid ?? undefined)) lastPushedReasoning = key
}

/** True when the active conversation pinned a different model than the host's. */
function sessionOverrides(hostModelId: string): boolean {
  const bound = resolveSessionModel?.() ?? null
  return Boolean(bound && bound !== hostModelId)
}

async function pushActiveToHost(): Promise<void> {
  if (!(isTuiHostConnected() || (await probeTuiHost()))) return
  const hub = getLlmHub()
  const bound = resolveSessionModel?.() ?? null
  const model = selectPushModel(hub.models, hub.activeModelId, bound)
  if (!model) return
  const provider = hub.providers.find((p) => p.id === model.providerId) ?? null
  if (knownHostProviderIds.length === 0) {
    const snap = await tuiFetchLlm()
    if (snap) knownHostProviderIds = snap.providers.map((p) => p.id)
  }
  const input = {
    model,
    provider,
    knownProviderIds: knownHostProviderIds,
  }
  const stamp = hostPushStamp(input)
  if (lastPush && sameHostPush(lastPush, stamp)) return
  const result = await tuiApplyLlm(buildHostLlmPatch(input))
  if (result.ok) lastPush = stamp
}

async function pullHostIntoHub(): Promise<void> {
  const snap = await tuiFetchLlm()
  if (!snap?.model) return
  knownHostProviderIds = snap.providers.map((p) => p.id)
  setHostLlm({ model: snap.model, reasoning: String(snap.reasoning ?? 'off') })

  const activeProvider =
    snap.providers.find((p) => p.id === snap.activeProvider) ?? snap.providers[0]
  const ctxCap = snap.ctxCap > 0 ? snap.ctxCap : snap.contextTokens
  const hostThreshold =
    typeof snap.compactThreshold === 'number' && Number.isFinite(snap.compactThreshold)
      ? Math.min(0.85, Math.max(0.1, snap.compactThreshold))
      : 0.85
  const hubBefore = getLlmHub()
  const bound = resolveSessionModel?.() ?? null
  // Adopt the host's model only for a client that has no catalogue of its own
  // yet. Adopting it on every connect is what let one window's host snapshot
  // become the other window's active model (and then be pushed right back).
  const activate = !hubBefore.activeModelId && !bound
  const seeded = ensureHostModelInHub({
    model: snap.model,
    baseUrl: activeProvider?.baseUrl,
    providerId: activeProvider?.id ?? 'tui-host',
    providerLabel: activeProvider?.label ?? 'TUI 运行时',
    contextTokens: ctxCap,
    compressThresholdTokens: ctxCap && ctxCap > 0 ? Math.floor(ctxCap * hostThreshold) : undefined,
    wireFormat: asWire(activeProvider?.wireFormat ?? snap.wireFormat),
    activate,
  })
  if (seeded && activate) {
    const seededModel = getLlmHub().models.find((m) => m.id === seeded)
    const seededProvider = seededModel
      ? (getLlmHub().providers.find((p) => p.id === seededModel.providerId) ?? null)
      : null
    if (seededModel) {
      lastPush = hostPushStamp({
        model: seededModel,
        provider: seededProvider,
        knownProviderIds: knownHostProviderIds,
      })
    }
  }

  // Thinking blocks only appear when TUI reasoning ≠ off. Seed the host from
  // this conversation's intent (its own binding, else 设置 → 通用), not from a
  // blanket app default that would overwrite a per-conversation choice.
  if (!reasoningBootstrapped) {
    reasoningBootstrapped = true
    // Seed the dedupe with what the host already has, for THIS conversation,
    // so the sync below is a no-op unless the conversation pinned another tier.
    lastPushedReasoning = reasoningPushKey(
      resolveActiveSession?.() ?? null,
      toReasoningEffort(snap.reasoning),
    )
    await syncActiveReasoningToHost()
  }

  const hub = getLlmHub()
  const match = hub.models.find((m) => m.modelId === snap.model || m.id === snap.model)
  if (!match) return
  // Leave the pointer alone when the conversation owns a different model: the
  // store's switch effect will push that model, and adopting the host's (last
  // run's) model here would overwrite the user's per-conversation choice.
  if (sessionOverrides(match.id)) return
  if (match.id === hub.activeModelId) return
  await activateModel(match.id)
}

/**
 * Push the hub's active model to the host and wait for it to land.
 *
 * The background subscription is fire-and-forget, which is right for clicks but
 * wrong before a run: switching conversations changes the model, and the run
 * must not start against the previous conversation's model. Callers `await`
 * this after `activateModel`.
 */
export async function syncActiveModelToHost(): Promise<void> {
  await pushActiveToHost()
}

/** Start syncing once TUI host is the runtime. */
export function startTuiLlmSync(): () => void {
  stopTuiLlmSync()
  // Pull only. A push on connect made the host's own snapshot round-trip: the
  // seeded entry was selected, pushed back, and persisted over the provider row
  // another window had chosen. Pushes belong to a user action or a run.
  void pullHostIntoHub()
  unsubHub = subscribeLlmHub(() => {
    void pushActiveToHost()
  })
  // Settings → 通用「推理强度默认值」also drives the live host, but only for
  // conversations that did not pick their own tier (desiredReasoning()).
  unsubApp = subscribeAppSettings(() => {
    void syncActiveReasoningToHost()
  })
  unsubTui = subscribeTuiHost({
    onEvent: (event) => {
      if (event.type !== 'metrics') return
      const reasoning = event.metrics.reasoning
      if (typeof reasoning === 'string') {
        // Metrics describe the conversation that produced them; record the
        // stamp under that id so another conversation's sync is not skipped.
        const owner = typeof event.sessionId === 'string' ? event.sessionId : null
        lastPushedReasoning = reasoningPushKey(owner, toReasoningEffort(reasoning))
      }
      const model = typeof event.metrics.model === 'string' ? event.metrics.model : null
      if (!model) return
      setHostLlm({
        model,
        reasoning:
          typeof reasoning === 'string'
            ? reasoning
            : (hostLlm?.reasoning ?? toReasoningEffort(getAppSettings().reasoning)),
      })
      const hubBefore = getLlmHub()
      const bound = resolveSessionModel?.() ?? null
      // Catalogue the model the host reports, but only let it take the pointer
      // when this client had none. A background/subagent model must not silently
      // retarget the conversation the user is looking at.
      ensureHostModelInHub({ model, activate: !hubBefore.activeModelId && !bound })
      const hub = getLlmHub()
      const match = hub.models.find((m) => m.modelId === model)
      if (!match) return
      if (sessionOverrides(match.id)) return
      if (match.id === hub.activeModelId) return
      void activateModel(match.id)
    },
    onStatus: (connected) => {
      if (!connected) {
        setHostLlm(null)
        return
      }
      // A restarted host comes back on its own default effort and model.
      // Forget the dedupe stamp so the conversation's intent is re-asserted.
      lastPushedReasoning = null
      lastPush = null
      void pullHostIntoHub().then(() => syncActiveReasoningToHost())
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
