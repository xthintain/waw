/**
 * Browser client for the Node TUI host (HTTP + SSE on :5191, proxied as /tui-host).
 */
import type { PlanStage, PlanTodoStatus, SessionPlan, SessionPlanStatus } from '@waw/shared-types'
import { isTauriRuntime } from '../shell/isTauri'
import type {
  TuiAgentEvent,
  TuiApplyLlmPatch,
  TuiBuiltinSkillDetail,
  TuiBuiltinSkillRow,
  TuiCompactResult,
  TuiContextStats,
  TuiLlmSnapshot,
  TuiModulesView,
  TuiNetdiskBindReply,
  TuiNetdiskDevice,
  TuiNetdiskFlush,
  TuiNetdiskPoll,
  TuiNetdiskProjectsReply,
  TuiNetdiskStatus,
  TuiProjectMeta,
  TuiPullReport,
  TuiRunTarget,
  TuiSchedulerJob,
  TuiServerRow,
  TuiSessionMeta,
  TuiSessionRunState,
  TuiSkillInstallResult,
  TuiSkillMarketResult,
  TuiSkillResolveRequest,
  TuiSkillResolveResult,
  TuiTimelineList,
  TuiTimelineRestore,
  TuiTimelineSnapshot,
  TuiTreeInit,
  TuiSpecFeature,
  TuiSpecReadResult,
  TuiSpecWorkspaceIndex,
  TuiStoredAttachment,
  TuiStreamBlock,
  TuiTaskOutput,
  TuiTaskSummary,
  TuiToolEntry,
  TuiVerifyReport,
  TuiWorkflowRun,
  TuiWorkflowTemplate,
} from './tui-types'
import type { ParallelTask as TuiParallelTask } from './parallel-types'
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

function timeoutSignal(ms: number): AbortSignal | undefined {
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

async function post<T extends Record<string, unknown> = { ok: boolean }>(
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

export async function tuiRun(
  prompt: string,
  attachmentIds: string[] = [],
  sessionId?: string,
  target?: TuiRunTarget,
  /** The transcript line for an expanded slash command (the host stores it). */
  display?: string,
): Promise<{ ok: boolean; id?: string; message?: string; busy?: boolean }> {
  const r = await post<{ ok: boolean; id?: string; message?: string; code?: string }>('/run', {
    prompt,
    ...(display ? { display } : {}),
    // ALWAYS name the conversation. Without it the host targets whatever session
    // is active in its process, so a send from one chat could land in another.
    ...(sessionId ? { sessionId } : {}),
    ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
    // The endpoint travels WITH the run: `/llm` is process-wide and another
    // client can move it between this client's push and this request.
    ...target,
  })
  return {
    ok: r.ok,
    id: typeof r.id === 'string' ? r.id : undefined,
    message: r.message,
    busy: r.code === 'busy',
  }
}

/**
 * One request, one file: the host has no object store, so it takes the bytes
 * directly and answers with the content-addressed record (SHA-256 id).
 */
export async function tuiUploadAttachment(
  file: Blob,
  filename: string,
): Promise<{
  ok: boolean
  attachment?: TuiStoredAttachment
  /** Host error code (`bad_type`, `too_large`, …) — the UI turns it into a sentence. */
  code?: string
  message?: string
}> {
  try {
    const res = await fetch(`${base}/attachments?filename=${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    })
    const data = (await res.json()) as {
      ok?: boolean
      attachment?: TuiStoredAttachment
      code?: string
      message?: string
    }
    return {
      ok: Boolean(data.ok ?? res.ok),
      attachment: data.attachment,
      code: data.code,
      message: data.message ?? (res.ok ? undefined : res.statusText),
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** Re-run the last user turn; the host aborts any run in flight first. */
export async function tuiRegenerate(
  sessionId?: string,
  target?: TuiRunTarget,
): Promise<{ ok: boolean; id?: string; message?: string }> {
  const r = await post<{ ok: boolean; id?: string; message?: string }>('/regenerate', {
    ...(sessionId ? { sessionId } : {}),
    ...target,
  })
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined, message: r.message }
}

export type TuiHistoryPage = {
  blocks: TuiStreamBlock[]
  start: number
  end: number
  total: number
  hasMore: boolean
  before?: number
}

/** Backwards pagination over one stored transcript (web's "load older"). */
/**
 * Read a conversation's stored state WITHOUT adopting it as the host's active
 * session.
 *
 * `POST /resume` exists and does more (it flips `activeId`, restores the
 * checkpoint and the context stats), but calling it for a chat the user merely
 * typed into would swap the host's active conversation out from under a turn
 * running elsewhere. This peek answers the two things the composer needs —
 * "does this conversation exist on disk, and how full is its context" — from
 * disk only.
 */
export async function tuiResumePeek(id: string): Promise<{ ok: boolean; contextStats: null }> {
  try {
    const res = await fetch(`${base}/sessions/history?id=${encodeURIComponent(id)}&limit=1`, {
      cache: 'no-store',
    })
    if (!res.ok) return { ok: false, contextStats: null }
    const data = (await res.json()) as { ok?: boolean }
    return { ok: Boolean(data.ok), contextStats: null }
  } catch {
    return { ok: false, contextStats: null }
  }
}

export async function tuiFetchHistory(
  id: string,
  opts?: { limit?: number; before?: number },
): Promise<TuiHistoryPage | null> {
  const query = new URLSearchParams({ id })
  if (opts?.limit) query.set('limit', String(opts.limit))
  if (opts?.before != null) query.set('before', String(opts.before))
  try {
    const res = await fetch(`${base}/sessions/history?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean } & Partial<TuiHistoryPage>
    if (!data.ok || !Array.isArray(data.blocks)) return null
    return {
      blocks: data.blocks,
      start: data.start ?? 0,
      end: data.end ?? 0,
      total: data.total ?? 0,
      hasMore: Boolean(data.hasMore),
      ...(data.before != null ? { before: data.before } : {}),
    }
  } catch {
    return null
  }
}

export async function tuiFetchWorkflowTemplates(): Promise<TuiWorkflowTemplate[] | null> {
  try {
    const res = await fetch(`${base}/workflow/templates`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; templates?: unknown }
    if (!data.ok || !Array.isArray(data.templates)) return null
    return data.templates as TuiWorkflowTemplate[]
  } catch {
    return null
  }
}

export async function tuiSaveWorkflowTemplate(input: {
  name: string
  description?: string
  prompt: Record<string, unknown>
}): Promise<{ ok: boolean; template?: TuiWorkflowTemplate; message?: string }> {
  const r = await post<{ template?: TuiWorkflowTemplate }>('/workflow/templates', input)
  return { ok: r.ok, template: r.template, message: r.message }
}

/** Runs live in host memory, so `null` means "host unreachable / module off". */
export async function tuiFetchWorkflowRuns(sessionId?: string): Promise<TuiWorkflowRun[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base}/workflow/runs${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; runs?: unknown }
    if (!data.ok || !Array.isArray(data.runs)) return null
    return data.runs as TuiWorkflowRun[]
  } catch {
    return null
  }
}

export async function tuiStartWorkflowRun(input: {
  templateId?: string
  prompt?: Record<string, unknown>
  sessionId?: string
  /** Shown in the task panel and in the wake message. */
  label?: string
  /** Literal input slots (`<nodeId>.<field>`, e.g. `1.text`) for a template. */
  fills?: Record<string, unknown>
  /** Per-run overrides merged over the template's resources. */
  resources?: Record<string, unknown>
}): Promise<{ ok: boolean; run?: TuiWorkflowRun; message?: string }> {
  const r = await post<{ run?: TuiWorkflowRun }>('/workflow/run', input)
  return { ok: r.ok, run: r.run, message: r.message }
}

export async function tuiCancelWorkflowRun(
  runId: string,
): Promise<{ ok: boolean; message?: string }> {
  const r = await post('/workflow/runs/cancel', { runId })
  return { ok: r.ok, message: r.message }
}

/** The active plan, or null when there is none / the module is off (503). */
export async function tuiPlanRead(sessionId: string): Promise<SessionPlan | null> {
  try {
    const res = await fetch(`${base}/plan?sessionId=${encodeURIComponent(sessionId)}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; plan?: SessionPlan | null }
    return data.ok ? (data.plan ?? null) : null
  } catch {
    return null
  }
}

export interface TuiPlanMutationResult {
  ok: boolean
  plan?: SessionPlan | null
  message?: string
}

/** Add a top-level task, a sub-task, or a group (= sub-plan heading). */
export async function tuiPlanAddTodo(input: {
  sessionId: string
  title: string
  parentId?: string
  kind?: 'task' | 'group'
  stage?: PlanStage
  mustComplete?: boolean
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'add' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanUpdateTodo(input: {
  sessionId: string
  todoId: string
  title?: string
  status?: PlanTodoStatus
  stage?: PlanStage
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'update' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanDeleteTodo(input: {
  sessionId: string
  todoId: string
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/todo', { ...input, op: 'delete' })
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiPlanSetStatus(input: {
  sessionId: string
  status: SessionPlanStatus
}): Promise<TuiPlanMutationResult> {
  const r = await post<{ plan?: SessionPlan | null }>('/plan/status', input)
  return { ok: r.ok, plan: r.plan, message: r.message }
}

export async function tuiQueue(text: string, sessionId?: string): Promise<boolean> {
  const r = await post('/queue', { text, ...(sessionId ? { sessionId } : {}) })
  return r.ok
}

/** Run `prompt` in its own child conversation under `parentId`. */
export async function tuiCreateParallel(input: {
  parentId: string
  prompt: string
  modelId?: string
  reasoningEffort?: string
  /** A `/btw` temporary conversation rather than a delegated task. */
  aside?: boolean
  /** The card's name (the command the person typed), not the hidden prompt. */
  title?: string
  /**
   * The endpoint the child must use. The parent's run names its own target, so
   * a host whose config has no provider for that model would otherwise answer
   * the child with the stub.
   */
  target?: TuiRunTarget
}): Promise<{ ok: boolean; id?: string; message?: string }> {
  const { aside, target, ...rest } = input
  const r = await post<{ ok: boolean; id?: string; message?: string }>('/parallel', {
    ...rest,
    ...(target ?? {}),
    ...(aside ? { mode: 'aside' } : {}),
  })
  return { ok: r.ok, ...(r.id ? { id: r.id } : {}), ...(r.message ? { message: r.message } : {}) }
}

export async function tuiFetchParallel(parentId: string): Promise<TuiParallelTask[]> {
  try {
    const res = await fetch(`${base}/parallel?${new URLSearchParams({ parentId }).toString()}`)
    if (!res.ok) return []
    const data = (await res.json()) as { tasks?: TuiParallelTask[] }
    return Array.isArray(data.tasks) ? data.tasks : []
  } catch {
    return []
  }
}

export async function tuiFetchParallelOne(childId: string): Promise<TuiParallelTask | null> {
  try {
    const res = await fetch(`${base}/parallel/one?${new URLSearchParams({ childId }).toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { task?: TuiParallelTask }
    return data.task ?? null
  } catch {
    return null
  }
}

export async function tuiCancelParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/cancel', { childId })
  return r.ok
}

export async function tuiSeenParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/seen', { childId })
  return r.ok
}

export async function tuiRemoveParallel(childId: string): Promise<boolean> {
  const r = await post('/parallel/remove', { childId })
  return r.ok
}

export async function tuiRespond(id: string, answer: string, sessionId?: string): Promise<boolean> {
  // Name the conversation: the host resolves "who owns this question" by id
  // first, but the session is the unambiguous answer, and without it the reply
  // used to be filed under whichever chat happened to be in front.
  const r = await post('/respond', { id, answer, ...(sessionId ? { sessionId } : {}) })
  return r.ok
}

export async function tuiCancel(sessionId?: string): Promise<boolean> {
  const r = await post('/cancel', sessionId ? { sessionId } : {})
  return r.ok
}

export async function tuiNewSession(opts?: {
  projectId?: string
  title?: string
}): Promise<{ ok: boolean; id?: string }> {
  const r = await post<{ ok: boolean; id?: string }>('/new-session', {
    projectId: opts?.projectId,
    title: opts?.title,
  })
  return { ok: r.ok, id: typeof r.id === 'string' ? r.id : undefined }
}

export async function tuiCompact(): Promise<TuiCompactResult> {
  return post<TuiCompactResult>('/compact')
}

/**
 * Set the effort for one conversation.
 *
 * The host keeps an effort PER session; sending no id would land on whichever
 * conversation the host last touched, so the caller's id travels with it.
 */
export async function tuiSetReasoning(effort: string, sessionId?: string): Promise<boolean> {
  const r = await post('/reasoning', { effort, ...(sessionId ? { sessionId } : {}) })
  return r.ok
}

export type TuiGoalAction = 'pause' | 'resume' | 'activate' | 'clear'

/**
 * A goal control, plus the turn the host wants run afterwards.
 *
 * The host does not start that turn itself: a run with no client-side claim
 * duplicates its blocks in the transcript. It names the prompt and the caller
 * sends it through `/run`, where `startHostTurn` can account for it.
 */
export async function tuiGoalControl(
  action: TuiGoalAction,
  sessionId: string,
): Promise<{
  ok: boolean
  goal?: unknown
  message?: string
  followUp?: { prompt: string; display: string }
}> {
  return post<{ goal?: unknown; followUp?: { prompt: string; display: string } }>('/goal', {
    action,
    sessionId,
  })
}

/**
 * Record the objective the user just asked for, before the clarify turn runs.
 *
 * The capsule is the only place a goal is visible while it is being clarified,
 * and it can only draw a goal that exists. A refused set is not fatal: the
 * model's own `cmd::goal::update` still creates the record later, so the turn
 * proceeds either way and the error is dropped rather than blocking the send.
 */
export async function tuiGoalSet(
  objective: string,
  sessionId?: string,
): Promise<{ ok: boolean; goal?: unknown; message?: string }> {
  return post<{ goal?: unknown }>('/goal', {
    action: 'set',
    objective,
    ...(sessionId ? { sessionId } : {}),
  })
}

export type TuiPlanAction = 'pause' | 'resume' | 'done' | 'clear'

/** `/plan pause|resume|done|clear` — the host's plan routes map these to PlanStatus. */
export async function tuiPlanStatus(
  action: TuiPlanAction,
  sessionId: string,
): Promise<{ ok: boolean; plan?: unknown; message?: string }> {
  const status =
    action === 'pause'
      ? 'paused'
      : action === 'resume'
        ? 'active'
        : action === 'clear'
          ? 'cleared'
          : action
  return post<{ plan?: unknown }>('/plan/status', { status, sessionId })
}

/** `/plan <目标>` — create a plan without a model turn, like the web command. */
export async function tuiPlanCreate(
  objective: string,
  kind: 'project' | 'feature' | 'problem' | undefined,
  sessionId: string,
): Promise<{ ok: boolean; plan?: unknown; message?: string }> {
  return post<{ plan?: unknown }>('/plan/create', {
    objective,
    ...(kind ? { kind } : {}),
    sessionId,
  })
}

export async function tuiFetchModules(): Promise<TuiModulesView | null> {
  try {
    const res = await fetch(`${base}/modules`)
    if (!res.ok) return null
    return (await res.json()) as TuiModulesView
  } catch {
    return null
  }
}

export async function tuiSetModule(id: string, enabled: boolean): Promise<boolean> {
  const r = await post('/modules', { id, enabled })
  return r.ok
}

export async function tuiFetchPermissions(): Promise<{
  shellBlacklist: string[]
  toolBlacklist: string[]
} | null> {
  try {
    const res = await fetch(`${base}/permissions`)
    if (!res.ok) return null
    const data = (await res.json()) as {
      shellBlacklist?: string[]
      toolBlacklist?: string[]
    }
    return {
      shellBlacklist: data.shellBlacklist ?? [],
      toolBlacklist: data.toolBlacklist ?? [],
    }
  } catch {
    return null
  }
}

export async function tuiSavePermissions(body: {
  shellBlacklist: string[]
  toolBlacklist: string[]
}): Promise<{ ok: boolean; reason?: string }> {
  const r = await post('/permissions', body)
  return { ok: r.ok, reason: r.message }
}

export async function tuiFetchTools(): Promise<TuiToolEntry[]> {
  try {
    const res = await fetch(`${base}/tools`)
    if (!res.ok) return []
    const data = (await res.json()) as { tools?: TuiToolEntry[] }
    return data.tools ?? []
  } catch {
    return []
  }
}

/**
 * The host's own polish budget is 25s; ours is longer so its timeout wins and
 * the panel reports the reason instead of giving up first.
 */
const POLISH_TIMEOUT_MS = 35_000

export type TuiToolGuidanceSave = {
  name?: string
  usage?: string
  usageDefault?: string
  overridden?: boolean
}

/**
 * Store the user's "when to use me" note for a built-in tool. The note reaches
 * the provider on the NEXT run, not the one already streaming; `usage: ''`
 * restores the definition's own note.
 */
export async function tuiSaveToolGuidance(
  name: string,
  usage: string,
): Promise<TuiToolGuidanceSave & { ok: boolean; code?: string; message?: string }> {
  return post('/tool-guidance', { name, usage })
}

export type TuiToolGuidancePolish = {
  name?: string
  text?: string
  truncated?: boolean
}

/** Rewrite the draft with the default model. Sends the text to the provider. */
export async function tuiPolishToolGuidance(input: {
  name?: string
  text: string
}): Promise<TuiToolGuidancePolish & { ok: boolean; code?: string; message?: string }> {
  return post('/tool-guidance/polish', input, { timeoutMs: POLISH_TIMEOUT_MS })
}

/**
 * The host's own polish budget is 60s for a book (longer than the guidance
 * note's); ours is longer again so its timeout wins and the panel reports the
 * reason instead of giving up first.
 */
const SKILL_POLISH_TIMEOUT_MS = 75_000

export async function tuiFetchBuiltinSkills(): Promise<TuiBuiltinSkillRow[]> {
  try {
    const res = await fetch(`${base}/skills/builtin`)
    if (!res.ok) return []
    const data = (await res.json()) as { skills?: TuiBuiltinSkillRow[] }
    return data.skills ?? []
  } catch {
    return []
  }
}

/** One book in full, or null when the id is not a builtin book. */
export async function tuiFetchBuiltinSkill(id: string): Promise<TuiBuiltinSkillDetail | null> {
  try {
    const res = await fetch(`${base}/skills/builtin/${encodeURIComponent(id)}`)
    if (!res.ok) return null
    const data = (await res.json()) as { skill?: TuiBuiltinSkillDetail }
    return data.skill ?? null
  } catch {
    return null
  }
}

type SkillSaveResponse = {
  ok: boolean
  code?: string
  message?: string
  skill?: TuiBuiltinSkillDetail
}

/** Save the whole document; empty text restores the shipped book. */
export async function tuiSaveBuiltinSkill(id: string, text: string): Promise<SkillSaveResponse> {
  return post<{ skill?: TuiBuiltinSkillDetail }>(
    `/skills/builtin/${encodeURIComponent(id)}`,
    { text },
    { timeoutMs: 30_000 },
  )
}

export async function tuiRestoreBuiltinSkill(id: string): Promise<SkillSaveResponse> {
  return post<{ skill?: TuiBuiltinSkillDetail }>(
    `/skills/builtin/${encodeURIComponent(id)}/restore`,
    {},
    { timeoutMs: 30_000 },
  )
}

export type TuiSkillPolishResult = {
  ok: boolean
  code?: string
  message?: string
  text?: string
  truncated?: boolean
  hasFrontmatter?: boolean
  strippedFrontmatter?: boolean
}

/** Rewrite the body with the default model. Sends the book's body to the provider. */
export async function tuiPolishBuiltinSkill(input: {
  id?: string
  text: string
}): Promise<TuiSkillPolishResult> {
  return post('/skills/builtin/polish', input, { timeoutMs: SKILL_POLISH_TIMEOUT_MS })
}

export async function tuiFetchPlugins(): Promise<TuiServerRow[]> {
  try {
    const res = await fetch(`${base}/plugins`)
    if (!res.ok) return []
    const data = (await res.json()) as { servers?: TuiServerRow[] }
    return data.servers ?? []
  } catch {
    return []
  }
}

export type TuiPluginFileRow = {
  name: string
  file: string
  dir: string
  state: 'loaded' | 'disabled' | 'failed'
  reason?: string
}

export async function tuiFetchPluginFiles(): Promise<TuiPluginFileRow[]> {
  try {
    const res = await fetch(`${base}/plugin-files`)
    if (!res.ok) return []
    const data = (await res.json()) as { files?: TuiPluginFileRow[] }
    return data.files ?? []
  } catch {
    return []
  }
}

export async function tuiFetchPluginSource(
  name: string,
): Promise<{ ok: boolean; source?: string; reason?: string }> {
  try {
    const res = await fetch(`${base}/plugin-source/${encodeURIComponent(name)}`)
    const data = (await res.json()) as { ok?: boolean; source?: string; reason?: string }
    return {
      ok: Boolean(data.ok && data.source),
      source: data.source,
      reason: data.reason,
    }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiPluginControl(
  name: string,
  op: 'enable' | 'disable' | 'reload',
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post<{ ok: boolean; reason?: string }>('/plugins/control', { name, op })
  return { ok: r.ok, reason: r.reason ?? r.message }
}

/**
 * Hub SERVER control (MCP servers and skill books) — distinct from
 * `tuiPluginControl`, which drives the `*.plugin.mjs` files. `toggle` carries no
 * direction: the hub resolves it next to the state it reads.
 */
export async function tuiServerControl(
  id: string,
  op: 'toggle' | 'remove' | 'reload',
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post<{ ok: boolean; reason?: string }>('/plugin-servers/control', { id, op })
  return { ok: r.ok, reason: r.reason ?? r.message }
}

export type TuiResult<T> = { ok: true; value: T } | { ok: false; message: string }

export async function tuiSearchSkillMarket(
  q: string,
  sources: Array<'github' | 'clawhub'>,
  limit: number,
): Promise<TuiResult<TuiSkillMarketResult>> {
  const params = new URLSearchParams({ q, limit: String(limit) })
  if (sources.length > 0) params.set('sources', sources.join(','))
  try {
    const res = await fetch(`${base}/plugin-market/search?${params.toString()}`)
    const data = (await res.json()) as TuiSkillMarketResult & { message?: string }
    if (!res.ok) return { ok: false, message: data.message ?? res.statusText }
    return { ok: true, value: data }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function tuiResolveSkill(
  req: TuiSkillResolveRequest,
): Promise<TuiResult<TuiSkillResolveResult>> {
  const r = await post<TuiSkillResolveResult & { message?: string }>('/plugin-market/resolve', req)
  if (!r.ok) return { ok: false, message: r.message ?? 'preview failed' }
  return { ok: true, value: r }
}

export async function tuiInstallSkill(
  req: TuiSkillResolveRequest & { name?: string; description?: string },
): Promise<TuiResult<TuiSkillInstallResult>> {
  const r = await post<TuiSkillInstallResult & { message?: string }>('/plugin-market/install', req)
  if (!r.ok) return { ok: false, message: r.message ?? 'install failed' }
  return { ok: true, value: r }
}

export async function tuiFetchSessions(): Promise<TuiSessionMeta[]> {
  try {
    const res = await fetch(`${base}/sessions`)
    if (!res.ok) return []
    const data = (await res.json()) as { sessions?: TuiSessionMeta[] }
    return data.sessions ?? []
  } catch {
    return []
  }
}

export async function tuiFetchProjects(): Promise<TuiProjectMeta[]> {
  try {
    const res = await fetch(`${base}/projects`)
    if (!res.ok) return []
    const data = (await res.json()) as { projects?: TuiProjectMeta[] }
    return data.projects ?? []
  } catch {
    return []
  }
}

/**
 * Bind this conversation's workspace: a remote project (`ssh://alias/path`), a
 * local project (its absolute directory), or `null` for the host's default.
 */
export async function tuiSetWorkspace(
  sessionId: string,
  location: string | null,
): Promise<{ ok: boolean; message?: string }> {
  if (location?.startsWith('ssh://')) {
    try {
      const { getSshPassphrase } = await import('../settings/ssh-remote')
      const { syncSshPassphrase } = await import('../shell/ssh-discover')
      const pass = getSshPassphrase()
      if (pass) await syncSshPassphrase(pass)
    } catch {
      /* browse/tool paths still pass passphrase inline when available */
    }
  }
  // 工作区按会话绑定：不带 sessionId 会把别的对话的远程根一起改掉。
  const r = await post('/workspace', { sessionId, location })
  return { ok: r.ok, message: r.message }
}

export async function tuiUpsertProject(
  project: TuiProjectMeta,
): Promise<{ ok: boolean; message?: string }> {
  const r = await post('/projects', project)
  return { ok: r.ok, ...(r.message ? { message: r.message } : {}) }
}

export async function tuiPatchSessionMeta(
  id: string,
  patch: {
    projectId?: string
    title?: string
    pinned?: boolean
    archived?: boolean
    avgTokPerSec?: number | null
  },
): Promise<boolean> {
  const r = await post('/sessions/meta', { id, ...patch })
  return r.ok
}

/** Permanently remove a session (meta row + JSONL). */
export async function tuiDeleteSession(id: string): Promise<boolean> {
  const r = await post('/sessions/delete', { id })
  return r.ok
}

/** Remove a project; when `deleteSessions` is true, also wipe its conversations. */
export async function tuiDeleteProject(
  id: string,
  opts?: { deleteSessions?: boolean },
): Promise<boolean> {
  const r = await post('/projects/delete', {
    id,
    deleteSessions: opts?.deleteSessions ?? false,
  })
  return r.ok
}

export async function tuiSyncMeta(): Promise<boolean> {
  const r = await post('/meta/sync')
  return r.ok
}

/**
 * Project timeline (`/tree/*` on the TUI host).
 *
 * `location` is the project's own location — the relative name the user typed
 * for a created project, or an absolute path — and the host resolves it. A
 * reply with `available: false` means the Go side (`native/bdy-core`) has not
 * been built; the sidebar hides the entry rather than offering a dead button.
 */
export async function tuiTreeNodes(location: string): Promise<TuiTimelineList> {
  try {
    const res = await fetch(`${base}/tree/nodes?location=${encodeURIComponent(location)}`, {
      cache: 'no-store',
    })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiTimelineList>
    return { ...data, ok: data.ok ?? res.ok, available: data.available ?? true }
  } catch {
    return { ok: false, available: false, message: '宿主未连接' }
  }
}

export async function tuiTreeSnapshot(body: {
  location: string
  sessionId: string
  message: string
}): Promise<TuiTimelineSnapshot> {
  return post<TuiTimelineSnapshot>('/tree/snapshot', body)
}

export async function tuiTreeRestore(body: {
  location: string
  commitId: string
  projectId?: string
}): Promise<TuiTimelineRestore> {
  return post<TuiTimelineRestore>('/tree/restore', body)
}

/**
 * Mount an engineering tree: `.bdynd/`, Git init/import, post-commit hook and
 * the first local backup. Importing a large repository can take minutes, so
 * this call gets a budget well beyond the control-plane 30 s.
 */
export async function tuiTreeInit(body: { location: string }): Promise<TuiTreeInit> {
  return post<TuiTreeInit>('/tree/init', body, { timeoutMs: 11 * 60_000 })
}

/**
 * The netdisk login's account state, plus (when a project location resolves)
 * that project's sync status. `needsProject` is a normal state, not an error:
 * logging in works without a project.
 */
export async function tuiFetchNetdiskStatus(location: string): Promise<TuiNetdiskStatus> {
  const empty: TuiNetdiskStatus = {
    ok: false,
    available: true,
    hasApp: false,
    appSource: 'missing',
    appKeyHint: '',
    secretKeyHint: '',
    token: { present: false, valid: false, expiresAt: '', source: 'none' },
    needsProject: true,
  }
  try {
    const query = location.trim() ? `?location=${encodeURIComponent(location)}` : ''
    const res = await fetch(`${base}/tree/netdisk/status${query}`, { cache: 'no-store' })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskStatus>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
    }
  } catch {
    return { ...empty, ok: false, available: false, message: '宿主未连接' }
  }
}

export async function tuiNetdiskSaveCredentials(body: {
  appKey: string
  secretKey: string
}): Promise<TuiNetdiskStatus> {
  return post<TuiNetdiskStatus>('/tree/netdisk/credentials', body)
}

export async function tuiNetdiskAuthBegin(): Promise<TuiNetdiskDevice> {
  return post<TuiNetdiskDevice>('/tree/netdisk/auth/begin', {})
}

export async function tuiNetdiskAuthPoll(body: {
  deviceCode: string
  location?: string
}): Promise<TuiNetdiskPoll> {
  return post<TuiNetdiskPoll>('/tree/netdisk/auth/poll', body)
}

/**
 * Every project root under the app sandbox. Works without a local project —
 * the picker must list remotes before anything is bound.
 */
export async function tuiNetdiskProjects(location: string): Promise<TuiNetdiskProjectsReply> {
  const empty: TuiNetdiskProjectsReply = { ok: false, available: true, repos: [] }
  try {
    const query = location.trim() ? `?location=${encodeURIComponent(location)}` : ''
    const res = await fetch(`${base}/tree/netdisk/projects${query}`, { cache: 'no-store' })
    const data = (await res.json().catch(() => ({}))) as Partial<TuiNetdiskProjectsReply>
    return {
      ...empty,
      ...data,
      ok: res.ok && data.ok !== false,
      available: data.available ?? true,
      repos: Array.isArray(data.repos) ? data.repos : [],
    }
  } catch {
    return { ...empty, ok: false, available: false, message: '宿主未连接' }
  }
}

export async function tuiNetdiskBind(body: {
  location: string
  projectId?: string
  remoteRoot?: string
  name?: string
}): Promise<TuiNetdiskBindReply> {
  return post<TuiNetdiskBindReply>('/tree/netdisk/bind', body)
}

/** Imports what the remote has and the local timeline does not; never rewrites. */
export async function tuiNetdiskPull(body: {
  location: string
  dryRun?: boolean
}): Promise<TuiPullReport> {
  return post<TuiPullReport>('/tree/netdisk/pull', body)
}

export async function tuiNetdiskVerify(location: string): Promise<TuiVerifyReport> {
  return post<TuiVerifyReport>('/tree/netdisk/verify', { location })
}

export async function tuiNetdiskSync(
  location: string,
): Promise<TuiNetdiskFlush & { ok: boolean; message?: string }> {
  return post<TuiNetdiskFlush>('/tree/netdisk/sync', { location })
}

export async function tuiResume(id: string): Promise<{
  ok: boolean
  title?: string
  blocks?: TuiStreamBlock[]
  contextStats?: TuiContextStats
  /** The unfinished turn the host still holds for this conversation. */
  run?: TuiSessionRunState
  message?: string
}> {
  return post<{
    ok: boolean
    title?: string
    blocks?: TuiStreamBlock[]
    contextStats?: TuiContextStats
    run?: TuiSessionRunState
  }>('/resume', { id })
}

/**
 * Ask what the host is doing with a conversation right now.
 *
 * The SSE stream only carries changes from the moment it connected, so a client
 * that (re)joins mid-run — the desktop was restarted, or the stream dropped —
 * has to ask, exactly as the web agent's `sync` does. `null` means the host
 * holds no unfinished turn; `undefined` means the host could not be asked — a
 * caller must not settle a live run on "no answer".
 */
export async function tuiFetchRunState(
  sessionId: string,
): Promise<TuiSessionRunState | null | undefined> {
  try {
    const res = await fetch(`${base}/run-state?sessionId=${encodeURIComponent(sessionId)}`, {
      cache: 'no-store',
    })
    if (!res.ok) return undefined
    const data = (await res.json()) as { run?: TuiSessionRunState | null }
    return data.run ?? null
  } catch {
    return undefined
  }
}

export async function tuiProbeModels(body: {
  baseUrl: string
  apiKey?: string
  wireFormat?: string
  authStrategy?: string
}): Promise<{
  ok: boolean
  models: Array<{ id: string; ownedBy?: string }>
  endpoint?: string
  error?: string
}> {
  try {
    const data = await post<{
      ok: boolean
      models?: Array<{ id: string; ownedBy?: string }>
      endpoint?: string
      error?: string
    }>('/llm/probe-models', body)
    return {
      ok: data.ok,
      models: data.models ?? [],
      endpoint: data.endpoint,
      error: data.error ?? data.message,
    }
  } catch (err) {
    return { ok: false, models: [], error: err instanceof Error ? err.message : '本机 host 未响应' }
  }
}

export async function tuiFetchLlm(): Promise<TuiLlmSnapshot | null> {
  try {
    const res = await fetch(`${base}/llm`)
    if (!res.ok) return null
    return (await res.json()) as TuiLlmSnapshot
  } catch {
    return null
  }
}

export async function tuiApplyLlm(
  patch: TuiApplyLlmPatch,
): Promise<{ ok: boolean; reason?: string }> {
  const r = await post('/llm', patch)
  return { ok: r.ok, reason: r.message }
}

// ---- background tasks -------------------------------------------------------
// The registry lives in the host's `tasks` module. `null` from a read means the
// host is unreachable or the module is off; a failed kill says why (404 unknown
// task, 409 already finished) so the panel can refresh instead of guessing.

export async function tuiFetchTasks(sessionId?: string): Promise<TuiTaskSummary[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base}/tasks${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; tasks?: unknown }
    if (!data.ok || !Array.isArray(data.tasks)) return null
    return data.tasks as TuiTaskSummary[]
  } catch {
    return null
  }
}

export async function tuiFetchTaskOutput(
  taskId: string,
  maxBytes?: number,
): Promise<TuiTaskOutput | null> {
  const query = new URLSearchParams({ taskId })
  if (maxBytes) query.set('maxBytes', String(maxBytes))
  try {
    const res = await fetch(`${base}/tasks/output?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; output?: TuiTaskOutput }
    return data.ok && data.output ? data.output : null
  } catch {
    return null
  }
}

export async function tuiKillTask(
  taskId: string,
): Promise<{ ok: boolean; task?: TuiTaskSummary; message?: string }> {
  const r = await post<{ task?: TuiTaskSummary }>('/tasks/kill', { taskId })
  return { ok: r.ok, task: r.task, message: r.message }
}

// ---- scheduled tasks --------------------------------------------------------
// The schedule lives in the host's `scheduler` module and is persisted there.
// `null` from a read means the host is unreachable or the module is off; a
// failed cancel returns the row's real status (200) or says why (404).

export async function tuiFetchSchedules(sessionId?: string): Promise<TuiSchedulerJob[] | null> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
  try {
    const res = await fetch(`${base}/schedules${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; jobs?: unknown }
    if (!data.ok || !Array.isArray(data.jobs)) return null
    return data.jobs as TuiSchedulerJob[]
  } catch {
    return null
  }
}

export async function tuiCreateSchedule(input: {
  task: string
  runAt: number
  intervalMs?: number
  sessionId?: string
}): Promise<{ ok: boolean; job?: TuiSchedulerJob; message?: string }> {
  const r = await post<{ job?: TuiSchedulerJob }>('/schedules', input)
  return { ok: r.ok, job: r.job, message: r.message }
}

export async function tuiCancelSchedule(
  id: string,
): Promise<{ ok: boolean; removed?: boolean; job?: TuiSchedulerJob; message?: string }> {
  const r = await post<{ removed?: boolean; job?: TuiSchedulerJob }>('/schedules/cancel', { id })
  return { ok: r.ok, removed: r.removed, job: r.job, message: r.message }
}

// ---- spec index (spec-kit) --------------------------------------------------
// Read-only: the map and one section. `null` means the host is unreachable or
// the spec module is off — the panel shows that instead of an empty list.

export async function tuiFetchSpecIndex(
  feature?: string,
  sessionId?: string,
): Promise<TuiSpecWorkspaceIndex | TuiSpecFeature | null> {
  const params = new URLSearchParams()
  if (feature) params.set('feature', feature)
  if (sessionId) params.set('sessionId', sessionId)
  const query = params.size > 0 ? `?${params.toString()}` : ''
  try {
    const res = await fetch(`${base}/spec/index${query}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean; index?: unknown }
    if (!data.ok || !data.index || typeof data.index !== 'object') return null
    return data.index as TuiSpecWorkspaceIndex | TuiSpecFeature
  } catch {
    return null
  }
}

export async function tuiReadSpec(input: {
  feature?: string
  artifact: string
  file?: string
  section?: string
  offset?: number
  maxChars?: number
  sessionId?: string
}): Promise<TuiSpecReadResult | null> {
  const query = new URLSearchParams({ artifact: input.artifact })
  if (input.feature) query.set('feature', input.feature)
  if (input.file) query.set('file', input.file)
  if (input.sessionId) query.set('sessionId', input.sessionId)
  if (input.section) query.set('section', input.section)
  if (input.offset != null) query.set('offset', String(input.offset))
  if (input.maxChars != null) query.set('maxChars', String(input.maxChars))
  try {
    const res = await fetch(`${base}/spec/read?${query.toString()}`)
    if (!res.ok) return null
    const data = (await res.json()) as { ok?: boolean } & Partial<TuiSpecReadResult>
    if (!data.ok || typeof data.text !== 'string' || !data.artifact) return null
    return data as TuiSpecReadResult
  } catch {
    return null
  }
}
