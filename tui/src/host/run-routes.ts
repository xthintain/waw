import { type IncomingMessage, type ServerResponse } from 'node:http'

import { readJson, sendJson } from './http-io.js'

import type { Reasoning } from '../ui-state/model.js'

import { probeRemoteModels, type LlmAuthStrategy, type LlmWireFormat } from '@waw/llm-compat'

import { loadSession, pageBlocks } from '../local/history.js'

import { upsertMetaSession } from '../local/meta-db.js'

import type { HostDeps } from './host-deps.js'

import {
  buildGoalAuditPrompt,
  buildGoalClarifyPrompt,
  buildGoalPursueAfterConfirmPrompt,
} from '../plugins/pursuit/decide.js'
import type { Goal } from '../plugins/goal/store.js'

/** A run may name the wire it speaks; an unknown spelling is ignored, not guessed. */
function isWireFormat(value: string | undefined): value is LlmWireFormat {
  return value === 'openai_chat' || value === 'openai_responses' || value === 'anthropic_messages'
}

/** A caller-chosen endpoint must come with a freshly supplied key; never reuse
 * the host's stored key for an arbitrary baseUrl. */
function baseUrlNeedsApiKey(body: { baseUrl?: unknown; apiKey?: unknown }): boolean {
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
  if (!baseUrl) return false
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  return !apiKey
}

export async function handleRunRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: HostDeps,
  opts: { loopback?: boolean } = {},
): Promise<boolean> {
  if (opts.loopback === false) {
    sendJson(res, 403, { ok: false, message: 'loopback only' })
    return true
  }
  const { session, configDir } = deps
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const feed = session.feed
  if (req.method === 'GET' && path === '/llm') {
    sendJson(
      res,
      200,
      feed.llmSnapshot?.() ?? {
        model: '',
        reasoning: 'off',
        ctxCap: 0,
        activeProvider: null,
        providers: [],
      },
    )
    return true
  }

  // ---- GET /llm/models ---------------------------------------------------
  // What the ACTIVE provider says it offers, probed live. A distinct fact from
  // the client's own model catalogue (the desktop keeps one in `meta.sqlite`):
  // this one describes the kernel's current provider, which another window can
  // change through `/llm`. Reported verbatim — `{ok:false, reason}` is the
  // provider not answering, which is not an empty model list.
  if (req.method === 'GET' && path === '/llm/models') {
    if (!feed.providerModels) {
      sendJson(res, 503, { ok: false, models: [], reason: 'provider probing unavailable' })
      return true
    }
    sendJson(res, 200, await feed.providerModels())
    return true
  }

  // ---- GET /panel-settings -----------------------------------------------
  // The settings the panel must SHOW, read from the runtime the kernel will use
  // rather than from the constants a client was built with.
  if (req.method === 'GET' && path === '/panel-settings') {
    const settings = feed.panelSettings?.()
    if (!settings) {
      sendJson(res, 503, { ok: false, message: 'panel settings unavailable' })
      return true
    }
    sendJson(res, 200, { ok: true, ...settings })
    return true
  }

  // ---- GET /goal?sessionId= ----------------------------------------------
  // The read half of the goal capsule. The control routes below already push a
  // snapshot over SSE; a client that connects mid-conversation needs to ask.
  if (req.method === 'GET' && path === '/goal') {
    if (feed.isModuleEnabled?.('goal') === false) {
      sendJson(res, 503, { ok: false, message: 'goal module is disabled' })
      return true
    }
    const sessionId =
      (url.searchParams.get('sessionId') ?? '').trim() || feed.currentSessionId?.() || ''
    if (!sessionId) {
      sendJson(res, 400, { ok: false, message: 'sessionId required: no current session' })
      return true
    }
    const mod = feed.moduleApi<{ read?: (s?: string) => Promise<Goal | null> }>('goal')
    if (!mod?.read) {
      sendJson(res, 503, { ok: false, message: 'goal module is disabled' })
      return true
    }
    try {
      const goal = await mod.read(sessionId)
      // A cleared goal is history, not state: reporting it would draw a capsule
      // for something the user closed.
      sendJson(res, 200, { ok: true, goal: goal && goal.status !== 'cleared' ? goal : null })
    } catch (err) {
      sendJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
    }
    return true
  }

  if (req.method === 'POST' && path === '/run') {
    const body = (await readJson(req)) as {
      prompt?: string
      sessionId?: string
      modelId?: string
      model?: string
      provider?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      reasoningEffort?: string
      reasoningDialect?: string
      attachmentIds?: unknown
      /** The line the transcript shows when `prompt` is a slash expansion. */
      display?: string
    }
    const prompt = (body.prompt ?? '').trim()
    if (!prompt) {
      sendJson(res, 400, { ok: false, message: 'prompt required' })
      return true
    }
    if (baseUrlNeedsApiKey(body)) {
      sendJson(res, 400, { ok: false, message: 'apiKey required when overriding baseUrl' })
      return true
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []
    // A run for a conversation this process has never opened continues what is
    // on disk. An already-open one is left alone: reloading would replace the
    // history (including a turn in flight) with the older file.
    if (sessionId && !(feed.hasSession?.(sessionId) ?? false)) {
      await feed.session?.(sessionId)
    }
    // `run` is a no-op while the conversation already has one. Saying `ok` here
    // made the desktop clear its composer for a message the host dropped.
    if (feed.isRunning?.(sessionId || undefined) ?? false) {
      sendJson(res, 409, {
        ok: false,
        code: 'busy',
        message: 'this conversation already has a run in progress',
      })
      return true
    }
    feed.run(prompt, {
      ...(sessionId ? { sessionId } : {}),
      ...(body.modelId ? { modelId: body.modelId } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.provider ? { provider: body.provider } : {}),
      ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
      ...(isWireFormat(body.wireFormat) ? { wireFormat: body.wireFormat } : {}),
      ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort as Reasoning } : {}),
      ...(body.reasoningDialect ? { reasoningDialect: body.reasoningDialect } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
      ...(typeof body.display === 'string' && body.display.trim()
        ? { displayPrompt: body.display.trim() }
        : {}),
    })
    const id = sessionId || (feed.currentSessionId?.() ?? undefined)
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return true
  }

  if (req.method === 'POST' && path === '/queue') {
    const body = (await readJson(req)) as {
      text?: string
      sessionId?: string
      attachmentIds?: unknown
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    // Files travel with the interjection, exactly like a normal run's
    // `attachmentIds`. Without them the queued turn reached the model as text
    // only while the desktop's bubble showed a thumbnail.
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : []
    feed.queue(body.text ?? '', sessionId, attachmentIds)
    sendJson(res, 200, { ok: true })
    return true
  }

  if (req.method === 'POST' && path === '/respond') {
    const body = (await readJson(req)) as { id?: string; answer?: string; sessionId?: string }
    if (!body.id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    // A refusal must not read as success: the desktop closes its dialog on
    // `ok` and the run would stay parked with nobody able to answer it.
    const accepted = feed.respond(body.id, body.answer ?? '', sessionId)
    sendJson(res, accepted ? 200 : 409, {
      ok: accepted,
      ...(accepted ? {} : { message: 'no conversation is waiting on this question' }),
    })
    return true
  }

  if (req.method === 'POST' && path === '/cancel') {
    const body = (await readJson(req)) as { sessionId?: string }
    feed.cancel(typeof body.sessionId === 'string' ? body.sessionId : undefined)
    sendJson(res, 200, { ok: true })
    return true
  }

  if (req.method === 'POST' && path === '/new-session') {
    const body = (await readJson(req)) as { projectId?: string; title?: string }
    // HTTP clients keep MANY conversations alive (the desktop sidebar), so
    // creating one must not stop the run of whichever session the host happens
    // to hold active — that is another project's in-flight turn.
    const id = feed.newSession?.({ stopActive: false }) ?? null
    if (id) {
      const now = Date.now()
      upsertMetaSession(
        configDir,
        {
          id,
          title: typeof body.title === 'string' && body.title ? body.title : '新会话',
          createdAt: now,
          updatedAt: now,
          workspaceRoot: '',
        },
        {
          projectId:
            typeof body.projectId === 'string' && body.projectId ? body.projectId : undefined,
        },
      )
    }
    sendJson(res, 200, { ok: true, id })
    return true
  }

  if (req.method === 'POST' && path === '/compact') {
    const body = (await readJson(req)) as { sessionId?: string }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    const result = feed.compactOutcome
      ? await feed.compactOutcome(sessionId)
      : { ok: true, note: '', report: feed.compact?.(sessionId) ?? null }
    sendJson(res, 200, result)
    return true
  }

  if (req.method === 'POST' && path === '/reasoning') {
    const body = (await readJson(req)) as { effort?: string; sessionId?: string }
    const effort = body.effort as Reasoning | undefined
    if (effort) {
      feed.setReasoning?.(effort, typeof body.sessionId === 'string' ? body.sessionId : undefined)
    }
    sendJson(res, 200, { ok: true })
    return true
  }

  // Goal capsule controls. The `goal` module owns the state; with it off there
  // is nothing to control and the route says so rather than faking success.
  if (req.method === 'POST' && path === '/goal') {
    const body = (await readJson(req)) as {
      action?: string
      sessionId?: string
      objective?: string
    }
    const action = body.action ?? ''
    const controlAction =
      action === 'pause' || action === 'resume' || action === 'activate' || action === 'clear'
    // `set` seeds the record a `/goal <objective>` turn is about; the model then
    // clarifies it. Without it the capsule had nothing to draw until the model
    // happened to reach `cmd::goal::update`.
    if (!controlAction && action !== 'set') {
      sendJson(res, 400, { ok: false, message: 'action must be set|pause|resume|activate|clear' })
      return true
    }
    // The module switch is the authority: `moduleApi` still resolves after a
    // module is turned off (the capability stays registered), so ask the
    // enabled flag rather than inferring "available" from a successful lookup.
    if (feed.isModuleEnabled?.('goal') === false) {
      sendJson(res, 503, { ok: false, message: 'goal module is disabled' })
      return true
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined
    const mod = feed.moduleApi<{
      control: (a: 'pause' | 'resume' | 'activate' | 'clear', s?: string) => Promise<unknown>
      set?: (objective: string, s?: string) => Promise<unknown>
      read?: (s?: string) => Promise<Goal | null>
    }>('goal')
    if (!mod || !mod.control) {
      sendJson(res, 503, { ok: false, message: 'goal module is disabled' })
      return true
    }
    if (action === 'set') {
      const objective = typeof body.objective === 'string' ? body.objective.trim() : ''
      if (!objective) {
        sendJson(res, 400, { ok: false, message: 'objective required for set' })
        return true
      }
      if (!mod.set) {
        sendJson(res, 503, { ok: false, message: 'goal module cannot seed a goal' })
        return true
      }
      sendJson(res, 200, { ok: true, goal: await mod.set(objective, sessionId) })
      return true
    }
    // What the goal was BEFORE the switch, because the prompt to send depends on
    // where the loop stopped (web's `agent-gateway-hitl` does the same).
    const before = sessionId ? ((await mod.read?.(sessionId)) ?? null) : null
    const result = await mod.control(action as 'pause' | 'resume' | 'activate' | 'clear', sessionId)
    // Activate/resume means "keep going", and the click does not carry a chat
    // turn. The host does NOT start that turn itself: a run the client never
    // asked for has no requestId on its side, and its blocks land in the
    // transcript a second time next to the ones the stream already appended.
    // The answer names the prompt instead, and the caller sends it through the
    // same `/run` path as every other turn. A goal still in `clarifying` stays
    // there (control leaves it alone, as web does): the follow-up is the clarify
    // prompt again.
    const goal = result as Goal | null
    let followUp: { prompt: string; display: string } | null = null
    if (
      sessionId &&
      goal &&
      (action === 'activate' || action === 'resume') &&
      (goal.status === 'active' || goal.status === 'clarifying')
    ) {
      const live = await feed.runState?.(sessionId)
      if (!live?.live) {
        followUp = {
          prompt:
            goal.status === 'clarifying'
              ? buildGoalClarifyPrompt(goal.objective)
              : before?.status === 'awaiting_confirm'
                ? buildGoalPursueAfterConfirmPrompt(goal)
                : buildGoalAuditPrompt(goal),
          display: `/goal ${action}`,
        }
      }
    }
    sendJson(res, 200, { ok: true, goal: result, ...(followUp ? { followUp } : {}) })
    return true
  }

  if (req.method === 'POST' && path === '/modules') {
    const body = (await readJson(req)) as { id?: string; enabled?: boolean }
    if (!body.id || typeof body.enabled !== 'boolean') {
      sendJson(res, 400, { ok: false, message: 'id and enabled required' })
      return true
    }
    const result = feed.setModuleEnabled?.(body.id, body.enabled)
    sendJson(res, 200, { ok: true, result })
    return true
  }

  if (req.method === 'POST' && path === '/resume') {
    const body = (await readJson(req)) as {
      id?: string
      continue?: boolean
      modelId?: string
      reasoningEffort?: string
    }
    const id = (body.id ?? '').trim()
    if (!id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    const loaded = (await feed.session?.(id)) ?? null
    if (!loaded) {
      sendJson(res, 404, { ok: false, message: `unknown session: ${id}` })
      return true
    }
    // `continue` is the web agent's `resume`: open the conversation AND finish
    // the turn that stopped. Opening alone stays the default so the sidebar can
    // peek at a session without starting a run.
    const continued = body.continue === true ? ((await feed.resume?.(id)) ?? 'nothing') : undefined
    // Open AND reconcile in one round trip: a client that just started (page
    // reload, webview restart) must learn that the turn is still live — or that
    // it is parked on a question — before it draws the transcript as settled.
    const run = (await feed.runState?.(id)) ?? null
    sendJson(res, 200, {
      ok: true,
      title: loaded.title,
      blocks: loaded.blocks,
      ...(loaded.contextStats ? { contextStats: loaded.contextStats } : {}),
      ...(run ? { run } : {}),
      ...(continued ? { continued } : {}),
    })
    return true
  }

  if (req.method === 'GET' && path === '/run-state') {
    // The web agent's `sync`: the client asks what the host is actually doing,
    // because the stream it just joined only carries what changes from now on.
    const id = (url.searchParams.get('sessionId') ?? '').trim() || undefined
    const run = (await feed.runState?.(id)) ?? null
    sendJson(res, 200, { ok: true, ...(run ? { run } : {}) })
    return true
  }

  if (req.method === 'POST' && path === '/regenerate') {
    const body = (await readJson(req)) as {
      sessionId?: string
      modelId?: string
      model?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      reasoningEffort?: string
      reasoningDialect?: string
    }
    if (baseUrlNeedsApiKey(body)) {
      sendJson(res, 400, { ok: false, message: 'apiKey required when overriding baseUrl' })
      return true
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined
    const outcome =
      (await feed.regenerate?.(sessionId, {
        ...(sessionId ? { sessionId } : {}),
        ...(body.modelId ? { modelId: body.modelId } : {}),
        ...(body.model ? { model: body.model } : {}),
        ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
        ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
        ...(isWireFormat(body.wireFormat) ? { wireFormat: body.wireFormat } : {}),
        ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort as Reasoning } : {}),
        ...(body.reasoningDialect ? { reasoningDialect: body.reasoningDialect } : {}),
      })) ?? 'nothing'
    if (outcome === 'nothing') {
      sendJson(res, 409, { ok: false, message: 'no user turn to regenerate' })
      return true
    }
    const id = sessionId ?? feed.currentSessionId?.() ?? undefined
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return true
  }

  if (req.method === 'POST' && path === '/edit-resend') {
    const body = (await readJson(req)) as {
      sessionId?: string
      prompt?: unknown
      userTurnFromEnd?: unknown
      modelId?: string
      model?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      reasoningEffort?: string
      reasoningDialect?: string
    }
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
    if (!prompt) {
      sendJson(res, 400, { ok: false, message: 'prompt required' })
      return true
    }
    const userTurnFromEnd = body.userTurnFromEnd === undefined ? 0 : body.userTurnFromEnd
    if (
      typeof userTurnFromEnd !== 'number' ||
      !Number.isInteger(userTurnFromEnd) ||
      userTurnFromEnd < 0
    ) {
      sendJson(res, 400, { ok: false, message: 'userTurnFromEnd must be a non-negative integer' })
      return true
    }
    if (baseUrlNeedsApiKey(body)) {
      sendJson(res, 400, { ok: false, message: 'apiKey required when overriding baseUrl' })
      return true
    }
    if (!feed.editAndResend) {
      sendJson(res, 501, { ok: false, message: 'edit-resend unavailable' })
      return true
    }
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined
    const outcome = await feed.editAndResend(sessionId, {
      prompt,
      userTurnFromEnd,
      ...(sessionId ? { sessionId } : {}),
      ...(body.modelId ? { modelId: body.modelId } : {}),
      ...(body.model ? { model: body.model } : {}),
      ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
      ...(typeof body.apiKey === 'string' ? { apiKey: body.apiKey } : {}),
      ...(isWireFormat(body.wireFormat) ? { wireFormat: body.wireFormat } : {}),
      ...(body.reasoningEffort ? { reasoningEffort: body.reasoningEffort as Reasoning } : {}),
      ...(body.reasoningDialect ? { reasoningDialect: body.reasoningDialect } : {}),
    })
    if (outcome === 'nothing') {
      sendJson(res, 409, { ok: false, message: 'target user turn not found' })
      return true
    }
    const id = sessionId ?? feed.currentSessionId?.() ?? undefined
    sendJson(res, 200, { ok: true, ...(id ? { id } : {}) })
    return true
  }

  if (req.method === 'GET' && path === '/sessions/history') {
    // Backwards pagination over a stored transcript. `/resume` still returns the
    // whole thing (the desktop wants the tail on open); this is how a long
    // conversation reaches further back without re-reading the file per page.
    const id = (url.searchParams.get('id') ?? '').trim()
    if (!id) {
      sendJson(res, 400, { ok: false, message: 'id required' })
      return true
    }
    const rawLimit = Number(url.searchParams.get('limit') ?? '')
    const rawBefore = Number(url.searchParams.get('before') ?? '')
    try {
      const file = await loadSession(configDir, id)
      if (!file) {
        sendJson(res, 404, { ok: false, message: `unknown session: ${id}` })
        return true
      }
      const page = pageBlocks(
        file.blocks,
        Number.isFinite(rawLimit) ? rawLimit : 100,
        Number.isFinite(rawBefore) ? rawBefore : undefined,
      )
      sendJson(res, 200, { ok: true, id, ...page })
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      })
    }
    return true
  }

  if (req.method === 'POST' && path === '/llm/probe-models') {
    const body = (await readJson(req)) as {
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      authStrategy?: string
    }
    const baseUrl = (body.baseUrl ?? '').trim()
    let parsed: URL
    try {
      parsed = new URL(baseUrl)
    } catch {
      sendJson(res, 400, { ok: false, error: 'Base URL 无效' })
      return true
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      sendJson(res, 400, { ok: false, error: '只支持 http 或 https' })
      return true
    }
    const authStrategy = (body.authStrategy as LlmAuthStrategy | undefined) ?? 'bearer'
    const wireFormat = (body.wireFormat as LlmWireFormat | undefined) ?? 'openai_chat'
    // Use ONLY the key explicitly submitted with this request: the stored key
    // belongs to the configured endpoint, never to a caller-supplied one.
    const probeKey = typeof body.apiKey === 'string' ? body.apiKey : undefined
    let result = await probeRemoteModels({
      baseUrl,
      apiKey: probeKey,
      wireFormat,
      authStrategy,
    })
    // cc-switch :15721 answers GET /v1/models with {"models":[]} unless the
    // request carries anthropic-version + x-api-key. Retry the other header
    // style when a key was given and the first list is empty.
    if (result.ok && result.models.length === 0 && (probeKey ?? '').trim()) {
      const alternate: LlmAuthStrategy = authStrategy === 'anthropic' ? 'bearer' : 'anthropic'
      const second = await probeRemoteModels({
        baseUrl,
        apiKey: probeKey,
        wireFormat,
        authStrategy: alternate,
      })
      if (second.ok && second.models.length > 0) result = second
    }
    sendJson(res, 200, result)
    return true
  }

  if (req.method === 'POST' && path === '/llm') {
    const body = (await readJson(req)) as {
      model?: string
      baseUrl?: string
      apiKey?: string
      wireFormat?: string
      provider?: string
      contextTokens?: number
      compactThreshold?: number
      reasoningDialect?: string
      persist?: boolean
    }
    const result = feed.applyLlm?.(body) ?? { ok: false, reason: 'applyLlm unavailable' }
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }

  if (req.method === 'GET' && path === '/permissions') {
    sendJson(res, 200, { ok: true, ...session.permissions() })
    return true
  }

  if (req.method === 'POST' && path === '/permissions') {
    const body = (await readJson(req)) as {
      shellBlacklist?: unknown
      toolBlacklist?: unknown
    }
    const asList = (value: unknown): string[] | undefined =>
      Array.isArray(value) ? value.map((item) => String(item)) : undefined
    const result = session.setPermissions({
      shellBlacklist: asList(body.shellBlacklist),
      toolBlacklist: asList(body.toolBlacklist),
    })
    sendJson(res, result.ok ? 200 : 400, result)
    return true
  }
  return false
}
