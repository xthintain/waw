import type { StreamBlock } from './model.js'
import { initialState } from './reducer.js'
import type { AppState } from './reducer.js'

/**
 * The stream feed — the frontend consumes agent blocks from here. The agent's
 * generated token/tool content is the BACKEND SERVICE's job; this interface is
 * the seam where that stream plugs in. The default `localFeed()` is a
 * frontend-owned placeholder so the app is demonstrably alive without faking
 * an LLM — it labels every block as backend-pending.
 */
export interface Feed {
  /** Subscribe to streamed blocks. Returns an unsubscribe function. */
  subscribe(cb: (block: StreamBlock) => void): () => void
  /** Begin streaming the agent response for a prompt. */
  run(prompt: string): void
  /** Stop streaming and detach subscribers. */
  cancel(): void
}

export interface LocalFeedOptions {
  /** When true, emit every block synchronously (deterministic for tests). */
  immediate?: boolean
  /** Base delay between blocks in ms (default 45). */
  step?: number
}

const truncate = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n)}…` : s)

/**
 * A frontend-owned placeholder feed. On `run(prompt)` it streams a clearly-
 * labeled placeholder agent turn (open → placeholder text → meta → close) so
 * the stream proves the wiring; the real service feed replaces this one file.
 */
export function localFeed(opts: LocalFeedOptions = {}): Feed {
  const subs = new Set<(b: StreamBlock) => void>()
  let timers: ReturnType<typeof setTimeout>[] = []

  const emit = (b: StreamBlock) => subs.forEach((cb) => cb(b))

  return {
    subscribe(cb) {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    run(prompt) {
      const seq: StreamBlock[] = [
        { kind: 'open', label: 'agent' },
        {
          kind: 'text',
          text: `(agent — wired to service, backend pending) · "${truncate(prompt)}"`,
        },
        { kind: 'meta', text: '⋯ agent stream · service TBD' },
        { kind: 'close' },
      ]
      if (opts.immediate) {
        seq.forEach(emit)
        return
      }
      const step = opts.step ?? 45
      timers = seq.map((b, i) => setTimeout(() => emit(b), step * i))
    },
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
