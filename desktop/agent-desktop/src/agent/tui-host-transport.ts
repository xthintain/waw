/**
 * Browser client for the Node TUI host — transport only.
 *
 * Base-URL resolution, the SSE stream (cursor / mute detection / instance watch)
 * and the control-plane `post()`. Domain calls live in `./tui-host-api/*`.
 */
import type { TuiAgentEvent } from './tui-types'
import { isTauriRuntime } from '../shell/isTauri'
import { pushNotice } from '../lib/app-notice'

/**
 * Mirrors `tui/src/host/host-identity.ts`. The host and the shell are built
 * from the same repo but can be rebuilt independently; `/health` names the
 * protocol so a mismatch is visible instead of a puzzling half-broken UI.
 */
const TUI_HOST_PROTOCOL = 1

/**
 * Vite dev uses relative `/tui-host` (proxy). Packaged Tauri has no proxy —
 * talk to the host on loopback or the build would hydrate fixtures and look
 * like every conversation vanished.
 */
export function resolveTuiHostBase(): string {
  const fromEnv = (import.meta.env.VITE_TUI_HOST_URL as string | undefined)?.replace(/\/+$/, '')
  if (fromEnv) return fromEnv
  if (isTauriRuntime()) return 'http://127.0.0.1:5191'
  return '/tui-host'
}

/**
 * Where requests go. Fixed in the browser (Vite proxy) and in dev when
 * `VITE_TUI_HOST_URL` is set; the packaged shell asks the Rust side which port
 * it actually uses (`tuiHostPort` in desktop.json may move it off 5191).
 */
let base = resolveTuiHostBase()

let configurePromise: Promise<string> | null = null

/**
 * Ask the shell for the port before the first probe. Safe to call more than
 * once: a failed call leaves the default in place. In the browser this is a
 * no-op and the Vite proxy keeps working.
 */
export function configureTuiHost(): Promise<string> {
  configurePromise ??= (async () => {
    const fromEnv = (import.meta.env.VITE_TUI_HOST_URL as string | undefined)?.replace(/\/+$/, '')
    if (fromEnv || !isTauriRuntime()) return base
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const port = await invoke<number>('tui_host_port')
      if (Number.isInteger(port) && port > 0 && port < 65_536) {
        base = `http://127.0.0.1:${port}`
      }
    } catch {
      // Older shell without the command, or IPC not ready yet: keep the default
      // for this caller but let a later call ask again (the page may be probing
      // before the shell finishes wiring commands).
      configurePromise = null
    }
    return base
  })()
  return configurePromise
}

/**
 * Stop and start the host. Only the packaged app can do this; the browser
 * workflow expects a host started by hand.
 */
export async function restartTuiHost(): Promise<boolean> {
  if (!isTauriRuntime()) return false
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    return (await invoke<boolean>('restart_tui_host')) === true
  } catch {
    return false
  }
}

type Listener = {
  onEvent?: (event: TuiAgentEvent) => void
  onStatus?: (connected: boolean) => void
}

let source: EventSource | null = null
let connected = false
let streamInstance: string | null = null
/** The last instance this page has seen, kept across reconnects. */
let lastInstance = ''
let streamOpenedAt = 0
/** Last frame of ANY kind (the host pings `host` every 4s), for mute detection. */
let lastEventAt = 0
/** Sequence of the last applied frame, and the process that numbered it. */
let cursor = 0
let cursorInstance = ''
let watchTimer: ReturnType<typeof setInterval> | null = null

/**
 * How long a silent stream keeps its claim to the socket.
 *
 * The host pings every 4s, so 12s of silence means three missed pings: the pipe
 * is dead even if `readyState` still says OPEN. A dev proxy (or a `CONNECTING`
 * EventSource retrying after one) can sit like that forever while `/health`
 * keeps answering, and the shell froze — a run stayed "生成中" and a finished
 * goal kept its 进行中 capsule because no frame ever arrived again.
 */
const STREAM_MUTE_MS = 12_000

/**
 * A host can accept a connection and then wedged (a blocked child, a full
 * disk). Without a deadline the fetch, and the chat send behind it, never
 * settle. Health probes need a much shorter budget: they run on a timer.
 */
const CONTROL_TIMEOUT_MS = 30_000
const HEALTH_TIMEOUT_MS = 2_500

export function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

const listeners = new Set<Listener>()

function notifyStatus(next: boolean): void {
  if (connected === next) return
  connected = next
  for (const l of listeners) l.onStatus?.(next)
}

export async function post<T extends Record<string, unknown> = { ok: boolean }>(
  path: string,
  body?: unknown,
  options: { timeoutMs?: number } = {},
): Promise<T & { ok: boolean; message?: string }> {
  try {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      // Most calls are control-plane requests; the create-project flow mounts
      // Git history and needs its own budget.
      signal: timeoutSignal(options.timeoutMs ?? CONTROL_TIMEOUT_MS),
    })
    try {
      const data = (await res.json()) as T & { ok?: boolean; message?: string }
      return { ...data, ok: data.ok ?? res.ok }
    } catch {
      return { ok: res.ok, message: res.statusText } as T & { ok: boolean; message?: string }
    }
  } catch (error) {
    // The host is optional (demo / browser-only mode). A refused connection must
    // read as a failed request, not reject every caller that forgets to catch.
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    } as T & { ok: boolean; message?: string }
  }
}

export function getTuiHostBase(): string {
  return base
}

export function isTuiHostConnected(): boolean {
  return connected
}

export async function probeTuiHost(): Promise<boolean> {
  try {
    const res = await fetch(`${base}/health`, {
      method: 'GET',
      signal: timeoutSignal(HEALTH_TIMEOUT_MS),
    })
    if (!res.ok) return false
    const data = (await res.json()) as { ok?: boolean; protocol?: unknown }
    if (typeof data.protocol === 'number' && data.protocol !== TUI_HOST_PROTOCOL) {
      pushNotice(
        'host-protocol',
        `TUI 宿主协议 v${data.protocol} 与桌面 v${TUI_HOST_PROTOCOL} 不一致，部分功能可能不可用。`,
      )
    }
    return data.ok === true
  } catch {
    return false
  }
}

/**
 * Notice that the process behind the stream changed.
 *
 * A dead host never settled the runs it owned, and the replacement starts with
 * an empty replay buffer. Without telling the store, those runs keep their
 * `Running` indicator forever — the exact symptom of a "conversation that
 * paused by itself". Emitted once per change, from whichever probe saw it
 * first (the `/health` check or the `host` ping).
 */
function observeInstance(instance: string): void {
  if (!instance || instance === lastInstance) return
  const previous = lastInstance
  lastInstance = instance
  if (!previous) return
  for (const l of listeners) l.onEvent?.({ type: 'host_restarted', previous })
}

function forceReconnect(): void {
  source?.close()
  source = null
  streamInstance = null
  streamOpenedAt = 0
  // Arm the mute clock now: if the replacement never delivers a frame, the next
  // check must be able to try again rather than reading the old silence.
  lastEventAt = Date.now()
  notifyStatus(false)
  connectTuiHost()
}

/** Consecutive failed health checks; one blip must not grey every row. */
let healthFailStreak = 0

/**
 * The event stream must belong to the process that is listening now.
 *
 * `/health` is also the only signal that survives a proxy holding a dead
 * upstream's socket open — the Vite dev proxy does exactly that, so the
 * EventSource never errors and would otherwise keep reporting a host that is
 * gone. Two failures in a row mean the host is gone, not that the check blipped.
 */
async function checkHostInstance(): Promise<void> {
  let instance = ''
  try {
    const res = await fetch(`${base}/health`, {
      cache: 'no-store',
      signal: timeoutSignal(HEALTH_TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`health ${res.status}`)
    const data = (await res.json()) as { instance?: unknown }
    instance = typeof data.instance === 'string' ? data.instance : ''
  } catch {
    healthFailStreak += 1
    if (healthFailStreak >= 2) {
      healthFailStreak = 0
      forceReconnect()
    }
    return
  }
  healthFailStreak = 0
  if (!instance) return
  // The health answer names the process that is listening NOW. A different
  // instance means the previous one died (or was restarted) under the stream.
  observeInstance(instance)
  // Nothing attached any more (its own retries gave up — a 5xx answer is fatal
  // to EventSource): try again, so the app heals once the host is back.
  if (!source || source.readyState === EventSource.CLOSED) {
    connectTuiHost()
    return
  }
  const mute = lastEventAt > 0 && Date.now() - lastEventAt > STREAM_MUTE_MS
  if (source.readyState !== EventSource.OPEN) {
    // CONNECTING with the host alive is EventSource's own backoff; it can stay
    // there for good behind a proxy. Silence that long means take over.
    if (mute) forceReconnect()
    return
  }
  const stale = streamInstance
    ? streamInstance !== instance
    : streamOpenedAt > 0 && Date.now() - streamOpenedAt > 5_000
  if (stale || mute) forceReconnect()
}

function watchHostInstance(): void {
  if (watchTimer) return
  watchTimer = setInterval(() => {
    void checkHostInstance()
  }, 4_000)
  // A liveness check must never be the reason a Node process stays alive
  // (tests, the embedded host); the browser's numeric id has no unref.
  ;(watchTimer as unknown as { unref?: () => void }).unref?.()
}

export function connectTuiHost(): boolean {
  if (typeof EventSource === 'undefined') return false
  watchHostInstance()
  if (source && source.readyState !== EventSource.CLOSED) {
    notifyStatus(source.readyState === EventSource.OPEN)
    return true
  }
  source?.close()
  // Resume from the last frame applied (`?after=`), so a reconnect heals the
  // transcript instead of replaying the whole ring: the replay re-appends blocks
  // the shell already has.
  // `-1` is the instance-switch case: subscribe from now, no replay, because
  // the body reload is the sole writer of the transcript at that moment.
  const url =
    cursor === -1
      ? `${base}/events?after=-1`
      : cursor > 0
        ? `${base}/events?after=${cursor}`
        : `${base}/events`
  const es = new EventSource(url)
  source = es
  streamInstance = null
  lastEventAt = Date.now()
  es.onopen = () => {
    streamOpenedAt = Date.now()
    notifyStatus(true)
  }
  es.onerror = () => {
    notifyStatus(false)
    if (es.readyState === EventSource.CLOSED) source = null
  }
  es.onmessage = (msg) => {
    lastEventAt = Date.now()
    const seq = Number(msg.lastEventId)
    if (Number.isFinite(seq) && seq > 0) cursor = seq
    try {
      const event = JSON.parse(msg.data) as TuiAgentEvent
      if (event.type === 'host' && event.gap) {
        // Tell the shell before replaying: what it already drew is not
        // continuous with the frames that follow.
        for (const l of listeners) l.onEvent?.({ type: 'stream_gap' })
      }
      if (event.type === 'host' && event.instance) {
        // Another process numbers its frames from 1 again. Replaying its whole
        // buffer would race the `host_restarted` body reload: both would write
        // the same turn into the transcript, and the React commit order decides
        // whether it doubles or disappears. Ask the new process for frames from
        // now on and let disk be the only source of history (`after=-1`).
        if (cursorInstance && cursorInstance !== event.instance && cursor > 0) {
          cursor = -1
          cursorInstance = event.instance
          streamInstance = event.instance
          forceReconnect()
          return
        }
        cursorInstance = event.instance
        streamInstance = event.instance
        observeInstance(event.instance)
      }
      for (const l of listeners) l.onEvent?.(event)
    } catch {
      /* ignore malformed */
    }
  }
  return true
}

export function disconnectTuiHost(): void {
  source?.close()
  source = null
  notifyStatus(false)
}

export function subscribeTuiHost(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
