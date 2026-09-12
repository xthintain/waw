import type { AgentEvent } from './events.js'
import { initialState } from '../ui-state/reducer.js'
import type { AppState } from '../ui-state/reducer.js'
import { loadConfig } from '../config/index.js'
import type { AppConfig } from '../config/index.js'
import { createComposition } from '../agent/composition.js'
import { defectMounts } from '../plugin/demo/defect.js'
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
  /** Reply to a pending HITL question. */
  respond(id: string, answer: string): void
  /** Stop streaming and detach subscribers. */
  cancel(): void
}

/** Boot the demo plugin ecosystem + baseline metrics (stub demo surfacing; Spec B replaces). */
function bootEvents(): AgentEvent[] {
  return [
    ...defectMounts.map((request) => ({ type: 'pluginMount', request }) as AgentEvent),
    { type: 'metrics', metrics: { ctxUsed: 6_000 } },
  ]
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

  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))

  return {
    subscribe(cb) {
      subs.add(cb)
      bootEvents().forEach(emit)
      return () => subs.delete(cb)
    },
    run(prompt) {
      if (controller) return // a run is already active
      controller = new AbortController()
      if (!sessionId) {
        sessionId = newSessionId()
        startedAt = Date.now()
      }
      const messages: RunParams['messages'] = []
      const params = {
        prompt,
        signal: controller.signal,
        messages,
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
          controller = null
        })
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

/** A seeded session for the dev preview / tests only — NOT the runtime path. */
export function demoState(): AppState {
  return {
    ...initialState(),
    agentState: 'run',
    blocks: [
      { kind: 'user', text: '部署当前服务' },
      { kind: 'open', label: 'agent' },
      { kind: 'thinking', text: '先确认进程数与健康端点，再灰度重启三台网关。' },
      {
        kind: 'tool',
        name: 'shell::ls',
        status: 'done',
        duration: '420ms',
        note: '列出工作区根目录',
        output: 'docs/ services/ web/ tui/ packages/ infra/',
      },
      { kind: 'text', text: '配置三台网关，逐台滚动，等待健康检查通过后切流。' },
      { kind: 'close' },
      { kind: 'meta', text: '⋯ 9 lines · 2 tools · ctrl+e expand' },
    ],
  }
}
