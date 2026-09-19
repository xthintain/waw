import type { AgentEvent } from './events.js'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { ActionQueue } from '../agent/action-queue.js'
import { saveSession, newSessionId, titleFrom } from '../local/history.js'
import type { RunParams, TurnSnapshot } from '../agent/types.js'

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
  /** Begin streaming the agent response for a prompt. */
  run(prompt: string): void
  /**
   * Enqueue a user message typed while a run is active. The running kernel
   * drains the queue at its next turn, batching consecutive entries into one
   * merged request, so the interjection is answered within the same run instead
   * of being dropped (web-agent's `type:'queue'` semantics).
   */
  queue(text: string): void
  /** Reply to a pending HITL question. */
  respond(id: string, answer: string): void
  /** Stop streaming and detach subscribers. */
  cancel(): void
}

/** Build the live feed from a real agent kernel. `config` defaults to `loadConfig()`. */
export function kernelFeed(config?: AppConfig): Feed {
  const cfg = config ?? loadConfig()
  const kernel = createComposition(cfg)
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
    subscribe(cb) {
      subs.add(cb)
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
          void saveSession(cfg.configDir, {
            meta: {
              id: sessionId!,
              title: titleFrom(snap.title),
              createdAt: startedAt,
              updatedAt: Date.now(),
              workspaceRoot: cfg.workspaceRoot,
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
    cancel() {
      // Reject any pending HITL so the kernel's awaits unwedge instead of hanging.
      for (const { reject } of pending.values()) reject(new Error('aborted'))
      pending.clear()
      controller?.abort() // do NOT clear subs — a later run() reuses them
    },
  }
}
