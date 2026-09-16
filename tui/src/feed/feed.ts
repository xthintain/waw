import type { AgentEvent } from './events.js'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { ActionQueue } from '../agent/action-queue.js'
import {
  saveSession,
  newSessionId,
  titleFrom,
  listSessions,
  loadSession,
} from '../local/history.js'
import type { SessionMeta } from '../local/history.js'
import type { RunParams, TurnSnapshot } from '../agent/types.js'
import type { Reasoning, StreamBlock, TopMetrics } from '../ui-state/model.js'
import type { SessionConfig } from '../config/session-config.js'

/**
 * The agent event feed — the frontend consumes `AgentEvent`s from here. The
 * agent's generated token/tool content is the BACKEND SERVICE's job (or, later,
 * the plugin/kernel ecosystem); this interface is the seam where that stream
 * plugs in. The default `kernelFeed()` builds a real kernel via
 * `createComposition(config)` so the app is driven by the agent runner.
 */
export interface Feed {
  /** Subscribe to streamed events. Returns an unsubscribe function. */
  subscribe(cb: (e: AgentEvent) => void): () => void
  /**
   * The config-derived header values, readable SYNCHRONOUSLY so a consumer can
   * seed its first frame (no "boot lie" frame before the stream's metrics land).
   */
  metrics?(): Partial<TopMetrics>
  /** Begin streaming the agent response for a prompt. */
  run(prompt: string): void
  /**
   * Enqueue a user message typed while a run is active. The running kernel
   * drains the queue at its next turn, batching consecutive entries into one
   * merged request, so the interjection is answered within the same run instead
   * of being dropped (web-agent's `type:'queue'` semantics).
   */
  queue(text: string): void
  /**
   * Reply to a pending HITL question.
   */
  respond(id: string, answer: string): void
  /**
   * Switch the reasoning effort for follow-up requests. The kernel reads it per
   * LLM call, so the next turn already uses the new level. Session-scoped: the
   * config file is never touched, so a restart returns to the configured level.
   */
  setReasoning?(effort: Reasoning): void
  /**
   * Register the provider for the restorable configuration (model, reasoning
   * effort, chip order, panes). The App owns that state, the feed owns the
   * session file, so each saved session records the whole configuration instead
   * of just the kernel's half. Called as a closure so it always reads current
   * state; never throws.
   */
  setSessionConfig?(provider: () => SessionConfig): void
  /**
   * The saved sessions, newest first. The feed owns the session files (and the
   * config dir they live under), so listing and loading stay on this side of
   * the seam rather than the App reaching for the filesystem itself.
   */
  sessions?(): Promise<SessionMeta[]>
  /** The transcript of one saved session, or null when the id is unknown. */
  session?(id: string): Promise<{ blocks: StreamBlock[]; title: string } | null>
  /** Stop streaming and detach subscribers. */
  cancel(): void
}

/** Build the live feed from a real agent kernel. `config` defaults to `loadConfig()`. */
export function kernelFeed(config?: AppConfig): Feed {
  const cfg = config ?? loadConfig()
  // Runtime-switchable reasoning effort: the provider reads this through the
  // getter below, so a switch affects the very next request.
  let effort: Reasoning = cfg.llm.reasoningEffort
  // The App registers a provider for the restorable configuration; it is read at
  // save time, so a session always records the configuration in force for it.
  let sessionConfig: (() => SessionConfig) | null = null
  const kernel = createComposition(cfg, { reasoningEffort: () => effort })
  const subs = new Set<(e: AgentEvent) => void>()
  const pending = new Map<
    string,
    { resolve: (answer: string) => void; reject: (err: Error) => void }
  >()
  let controller: AbortController | null = null
  let sessionId: string | null = null
  let startedAt = 0
  let queue: ActionQueue | null = null

  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))

  return {
    metrics() {
      // The values the kernel will ACTUALLY use (config, not a UI default).
      return { model: cfg.llm.model, reasoning: effort, ctxCap: cfg.llm.contextTokens }
    },
    subscribe(cb) {
      subs.add(cb)
      // Late subscribers (and anyone reading only the event stream) still get the
      // real config values; the App already seeded its first frame via `metrics()`.
      // Regression: the chip used to show a hard-coded `reasoning: medium`, which
      // hid the fact that config defaulted to `off`.
      cb({
        type: 'metrics',
        metrics: { model: cfg.llm.model, reasoning: effort, ctxCap: cfg.llm.contextTokens },
      })
      return () => subs.delete(cb)
    },
    run(prompt) {
      if (controller) return // a run is already active
      controller = new AbortController()
      const q = new ActionQueue()
      queue = q
      if (!sessionId) {
        sessionId = newSessionId()
        startedAt = Date.now()
      }
      const messages: RunParams['messages'] = []
      const params = {
        prompt,
        signal: controller.signal,
        messages,
        actionQueue: q,
        onHtl: (id: string) =>
          new Promise<string>((resolve, reject) => {
            pending.set(id, { resolve, reject })
          }),
        onTurnEnd: (snap: TurnSnapshot) => {
          // Bind the whole configuration to the session, not just the kernel's
          // half: the header line carries model / reasoning effort / chip order
          // / panes so reopening a conversation can restore how it was set up.
          let config: SessionConfig | undefined
          try {
            config = sessionConfig?.()
          } catch {
            /* a failing provider must never lose the transcript */
          }
          void saveSession(cfg.configDir, {
            meta: {
              id: sessionId!,
              title: titleFrom(snap.title),
              createdAt: startedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
              ...(config ? { config } : {}),
            },
            messages: snap.messages,
            blocks: snap.blocks,
          })
        },
      }
      void (async () => {
        for await (const e of kernel.run(params)) emit(e)
      })()
        .catch((err) => {
          emit({ type: 'state', state: 'err' })
          void err
        })
        .finally(() => {
          queue?.clear()
          queue = null
          controller = null
        })
    },
    queue(text) {
      queue?.push(text)
    },
    respond(id, answer) {
      const p = pending.get(id)
      if (!p) return
      p.resolve(answer)
      pending.delete(id)
    },
    setReasoning(next) {
      if (next === effort) return
      effort = next
      // Session-only: the switch changes what the kernel requests from the next
      // turn on, and is deliberately NOT written back to config.json.
      emit({ type: 'block', block: { kind: 'meta', text: `reasoning → ${next}` } })
      emit({ type: 'metrics', metrics: { reasoning: next } })
    },
    setSessionConfig(provider) {
      sessionConfig = provider
    },
    async sessions() {
      // Never throws: a broken or unreadable sessions dir means "nothing to
      // resume", not a failed boot.
      try {
        return await listSessions(cfg.configDir)
      } catch {
        return []
      }
    },
    async session(id) {
      try {
        const file = await loadSession(cfg.configDir, id)
        if (!file) return null
        return { blocks: file.blocks, title: file.meta.title }
      } catch {
        return null
      }
    },
    cancel() {
      // Reject any pending HITL so the kernel's awaits unwedge instead of hanging.
      for (const { reject } of pending.values()) reject(new Error('aborted'))
      pending.clear()
      controller?.abort() // do NOT clear subs — a later run() reuses them
    },
  }
}
