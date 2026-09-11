import type { AgentEvent } from './events.js'
import { initialState } from '../ui-state/reducer.js'
import type { AppState } from '../ui-state/reducer.js'
import { defectMounts } from '../plugin/demo/defect.js'

/**
 * The agent event feed — the frontend consumes `AgentEvent`s from here. The
 * agent's generated token/tool content is the BACKEND SERVICE's job (or, later,
 * the plugin/kernel ecosystem); this interface is the seam where that stream
 * plugs in. The default `localFeed()` is a frontend-owned placeholder so the app
 * is demonstrably alive without faking an LLM — it labels every block as
 * backend-pending.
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

export interface LocalFeedOptions {
  /** When true, emit every event synchronously (deterministic for tests). */
  immediate?: boolean
  /** Base delay between events in ms (default 45). */
  step?: number
}

const truncate = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n)}…` : s)

/**
 * A frontend-owned placeholder feed. On `run(prompt)` it streams a clearly-
 * labeled placeholder agent turn (open → placeholder text → meta → close) so
 * the stream proves the wiring; the real service feed replaces this one file.
 */
export function localFeed(opts: LocalFeedOptions = {}): Feed {
  const subs = new Set<(e: AgentEvent) => void>()
  let timers: ReturnType<typeof setTimeout>[] = []

  const emit = (e: AgentEvent) => subs.forEach((cb) => cb(e))

  return {
    subscribe(cb) {
      subs.add(cb)
      // The demo plugin ecosystem surfaces at boot: every defect mount claims its
      // slot, then a baseline metrics snapshot keeps the topbar widget populated.
      defectMounts.forEach((request) => emit({ type: 'pluginMount', request }))
      emit({ type: 'metrics', metrics: { ctxUsed: 6000 } })
      return () => subs.delete(cb)
    },
    run(prompt) {
      const seq: AgentEvent[] = [
        { type: 'state', state: 'run' },
        { type: 'block', block: { kind: 'open', label: 'agent' } },
        {
          type: 'block',
          block: {
            kind: 'text',
            text: `(agent — wired to service, backend pending) · "${truncate(prompt)}"`,
          },
        },
        { type: 'block', block: { kind: 'meta', text: '⋯ agent stream · service TBD' } },
        { type: 'block', block: { kind: 'close' } },
        { type: 'state', state: 'done' },
      ]
      if (opts.immediate) {
        seq.forEach(emit)
        return
      }
      const step = opts.step ?? 45
      timers = seq.map((e, i) => setTimeout(() => emit(e), step * i))
    },
    respond() {},
    cancel() {
      timers.forEach(clearTimeout)
      timers = []
      subs.clear()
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
