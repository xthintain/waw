/**
 * The TUI's control plane for outbound Go agents, on HTTP long-poll instead of WS.
 *
 * WHY A HUB AT ALL
 *
 * The web agent's `RemoteAgentHub` exists because an agent lives behind NAT and
 * reverses INTO the server; once connected it is addressed by `agentId` like any
 * other tool surface. The TUI needs the same addressing so `misc::remote_agent_daemon`
 * (and the `agentWs` target kind) mean the same thing on both planes.
 *
 * WHY LONG-POLL
 *
 * The TUI host is an ordinary HTTP server (`http-host.ts`) and the agent is a Go
 * binary with no dependency beyond stdlib + websocket. A second WS endpoint would
 * duplicate the transport the web plane already has, and this program's WS story
 * is deliberately thin. So the agent registers, long-polls for work, and posts
 * replies. The semantics the hub offers are the ones callers depend on — address
 * by id, one reply per request, offline is an error — and the transport is a
 * detail behind them.
 *
 * WHAT THIS IS NOT
 *
 * Not a message queue: everything is in memory and a request that is queued when
 * the process exits is gone. That matches the web hub, where a disconnected agent
 * loses its socket entirely.
 */
import { randomUUID } from 'node:crypto'

export interface RemoteRequest {
  id: string
  method: string
  /** The agent's own token, echoed from registration (the Go side checks it). */
  token: string
  params?: unknown
}

export interface RemoteResponse {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

export interface RemoteAgentInfo {
  agentId: string
  workspace?: string
  hostname?: string
  /** ISO timestamps, as the web hub reports them. */
  connectedAt: string
  lastSeenAt: string
  /** Requests delivered but not answered yet. */
  pending: number
}

export interface RemoteRegisterInput {
  agentId: string
  token?: string
  workspace?: string
  hostname?: string
}

export type RemoteHubErrorCode = 'offline' | 'forbidden' | 'bad_request'

/** A refusal a transport maps to its own status code. */
export class RemoteHubError extends Error {
  constructor(
    readonly code: RemoteHubErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RemoteHubError'
  }
}

export interface RemoteHubOptions {
  /** Forget an agent that has not polled for this long. */
  offlineAfterMs?: number
  /** Swallow requests that were never collected for this long. */
  queuedTtlMs?: number
  /** Poll wait when the caller does not ask for one. */
  pollWaitMs?: number
  /** Injected in tests so the sweep does not depend on wall-clock sleeps. */
  now?: () => number
}

interface Waiter {
  resolve: (requests: RemoteRequest[]) => void
  timer: NodeJS.Timeout
}

interface Session {
  agentId: string
  token: string
  workspace?: string
  hostname?: string
  connectedAt: number
  lastSeenAt: number
  queue: Array<{ request: RemoteRequest; queuedAt: number }>
  waiter?: Waiter
}

interface Pending {
  agentId: string
  resolve: (response: RemoteResponse) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
  signal?: AbortSignal
  onAbort: () => void
}

const DEFAULT_OFFLINE_AFTER = 60_000
const DEFAULT_QUEUED_TTL = 120_000
const DEFAULT_POLL_WAIT = 25_000
const MAX_POLL_WAIT = 30_000
const MAX_AGENT_ID = 200

export class RemoteAgentHub {
  private readonly sessions = new Map<string, Session>()
  private readonly pending = new Map<string, Pending>()
  private readonly now: () => number
  private readonly offlineAfterMs: number
  private readonly queuedTtlMs: number
  private readonly defaultPollWaitMs: number
  private readonly sweep: NodeJS.Timeout
  private disposed = false

  constructor(opts: RemoteHubOptions = {}) {
    this.now = opts.now ?? (() => Date.now())
    this.offlineAfterMs = opts.offlineAfterMs ?? DEFAULT_OFFLINE_AFTER
    this.queuedTtlMs = opts.queuedTtlMs ?? DEFAULT_QUEUED_TTL
    this.defaultPollWaitMs = opts.pollWaitMs ?? DEFAULT_POLL_WAIT
    // A sweep rather than a timer per agent: an agent that stops polling has no
    // request in flight to notice it with, which is exactly the case the web
    // hub learns about from the socket closing.
    const every = Math.max(1_000, Math.min(10_000, Math.floor(this.offlineAfterMs / 3)))
    this.sweep = setInterval(() => this.expire(), every)
    this.sweep.unref()
  }

  /**
   * Register (or re-register) an agent.
   *
   * A re-register keeps the queue and the pending map, because a transport that
   * broke did not cancel the work: an answer to an already-delivered request may
   * still arrive over the new session, and an undelivered request is still valid.
   * The previous waiter, if any, is released with an empty batch so its HTTP
   * request can return instead of hanging until the client times out.
   */
  register(input: RemoteRegisterInput): { ok: true } | { ok: false; reason: string } {
    const agentId = String(input.agentId ?? '').trim()
    if (!agentId) return { ok: false, reason: 'agentId required' }
    if (agentId.length > MAX_AGENT_ID) return { ok: false, reason: 'agentId too long' }
    const at = this.now()
    const prev = this.sessions.get(agentId)
    if (prev) {
      this.releaseWaiter(prev)
      prev.token = String(input.token ?? prev.token)
      if (input.workspace !== undefined) prev.workspace = input.workspace
      if (input.hostname !== undefined) prev.hostname = input.hostname
      prev.connectedAt = at
      prev.lastSeenAt = at
      return { ok: true }
    }
    this.sessions.set(agentId, {
      agentId,
      token: String(input.token ?? ''),
      ...(input.workspace ? { workspace: input.workspace } : {}),
      ...(input.hostname ? { hostname: input.hostname } : {}),
      connectedAt: at,
      lastSeenAt: at,
      queue: [],
    })
    return { ok: true }
  }

  listOnline(): RemoteAgentInfo[] {
    return [...this.sessions.values()].map((s) => this.info(s))
  }

  get(agentId: string): RemoteAgentInfo | undefined {
    const s = this.sessions.get(agentId)
    return s ? this.info(s) : undefined
  }

  /**
   * Long-poll for work.
   *
   * Returns an empty array on timeout — "nothing happened" is the normal answer
   * of a long poll, not an error. `offline` means the agent must register again;
   * `forbidden` means another process is using this id and should not be answered.
   */
  async poll(agentId: string, token: string, waitMs?: number): Promise<RemoteRequest[]> {
    const s = this.sessions.get(agentId)
    if (!s) throw new RemoteHubError('offline', `remote agent offline: ${agentId}`)
    if (!this.tokenMatches(s, token)) {
      throw new RemoteHubError('forbidden', `remote agent token mismatch: ${agentId}`)
    }
    s.lastSeenAt = this.now()
    this.dropExpired(s)
    if (s.queue.length > 0) return s.queue.splice(0).map((entry) => entry.request)

    // One waiter per agent: a second poll releases the first with an empty batch
    // rather than letting two connections split the queue.
    this.releaseWaiter(s)
    const wait = Math.max(0, Math.min(waitMs ?? this.defaultPollWaitMs, MAX_POLL_WAIT))
    if (wait === 0) return []
    return new Promise<RemoteRequest[]>((resolve) => {
      const timer = setTimeout(() => {
        if (s.waiter?.timer === timer) s.waiter = undefined
        resolve([])
      }, wait)
      timer.unref()
      s.waiter = { resolve, timer }
    })
  }

  /** Accept answers. Unknown ids are counted, not fatal: a timeout may have raced them. */
  reply(
    agentId: string,
    token: string,
    responses: RemoteResponse[],
  ): { accepted: number; rejected: number } {
    const s = this.sessions.get(agentId)
    if (!s) throw new RemoteHubError('offline', `remote agent offline: ${agentId}`)
    if (!this.tokenMatches(s, token)) {
      throw new RemoteHubError('forbidden', `remote agent token mismatch: ${agentId}`)
    }
    s.lastSeenAt = this.now()
    let accepted = 0
    let rejected = 0
    for (const response of Array.isArray(responses) ? responses : []) {
      const id = typeof response?.id === 'string' ? response.id : ''
      const p = id ? this.pending.get(id) : undefined
      if (!p || p.agentId !== agentId) {
        rejected += 1
        continue
      }
      this.pending.delete(id)
      p.signal?.removeEventListener('abort', p.onAbort)
      clearTimeout(p.timer)
      p.resolve({ id, ok: response.ok === true, result: response.result, error: response.error })
      accepted += 1
    }
    return { accepted, rejected }
  }

  /**
   * Queue one request and wait for its answer.
   *
   * Rejects when the agent is not registered, when the caller aborts, or when the
   * timeout elapses. A failed RPC (the Go side answering `ok: false`) is a normal
   * resolve — the caller decides whether that is an error, exactly as on the web.
   */
  call(
    agentId: string,
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<RemoteResponse> {
    const s = this.sessions.get(agentId)
    if (!s) return Promise.reject(new Error(`remote agent offline: ${agentId}`))
    if (opts?.signal?.aborted) return Promise.reject(new Error('aborted'))

    const id = randomUUID()
    const timeoutMs = opts?.timeoutMs ?? 60_000
    return new Promise<RemoteResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        this.removeQueued(s, id)
        reject(new Error(`remote agent rpc timeout: ${method}`))
      }, timeoutMs)
      timer.unref()

      const onAbort = (): void => {
        this.pending.delete(id)
        this.removeQueued(s, id)
        clearTimeout(timer)
        reject(new Error('aborted'))
      }
      // Pending is installed BEFORE the request becomes visible to a poller: the
      // agent could otherwise answer faster than this map is written and the
      // answer would be counted as unknown.
      this.pending.set(id, {
        agentId,
        resolve,
        reject,
        timer,
        ...(opts?.signal ? { signal: opts.signal } : {}),
        onAbort,
      })
      opts?.signal?.addEventListener('abort', onAbort, { once: true })
      s.queue.push({
        request: { id, method, token: s.token, params },
        queuedAt: this.now(),
      })
      this.deliver(s)
    })
  }

  /** Drop an agent. Answers still in flight are rejected; queued work is discarded. */
  disconnect(agentId: string): boolean {
    const s = this.sessions.get(agentId)
    if (!s) return false
    this.sessions.delete(agentId)
    this.releaseWaiter(s)
    this.rejectFor(agentId, `remote agent offline: ${agentId}`)
    return true
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    clearInterval(this.sweep)
    for (const s of this.sessions.values()) this.releaseWaiter(s)
    this.sessions.clear()
    for (const [id, p] of this.pending) {
      this.pending.delete(id)
      clearTimeout(p.timer)
      p.signal?.removeEventListener('abort', p.onAbort)
      p.reject(new Error('remote agent hub disposed'))
    }
  }

  private info(s: Session): RemoteAgentInfo {
    let pending = 0
    for (const p of this.pending.values()) if (p.agentId === s.agentId) pending += 1
    return {
      agentId: s.agentId,
      ...(s.workspace ? { workspace: s.workspace } : {}),
      ...(s.hostname ? { hostname: s.hostname } : {}),
      connectedAt: new Date(s.connectedAt).toISOString(),
      lastSeenAt: new Date(s.lastSeenAt).toISOString(),
      pending,
    }
  }

  /** An empty token on either side means "no per-agent token" (loopback-only deployments). */
  private tokenMatches(s: Session, token: string): boolean {
    return s.token === '' || token === s.token
  }

  private deliver(s: Session): void {
    if (!s.waiter || s.queue.length === 0) return
    const { resolve, timer } = s.waiter
    s.waiter = undefined
    clearTimeout(timer)
    resolve(s.queue.splice(0).map((entry) => entry.request))
  }

  private releaseWaiter(s: Session): void {
    const waiter = s.waiter
    if (!waiter) return
    s.waiter = undefined
    clearTimeout(waiter.timer)
    waiter.resolve([])
  }

  private removeQueued(s: Session, id: string): void {
    const at = s.queue.findIndex((entry) => entry.request.id === id)
    if (at >= 0) s.queue.splice(at, 1)
  }

  private dropExpired(s: Session): void {
    const cutoff = this.now() - this.queuedTtlMs
    if (s.queue.length === 0) return
    s.queue = s.queue.filter((entry) => entry.queuedAt >= cutoff)
  }

  private expire(): void {
    if (this.disposed) return
    const cutoff = this.now() - this.offlineAfterMs
    for (const [agentId, s] of this.sessions) {
      if (s.lastSeenAt > cutoff) continue
      this.sessions.delete(agentId)
      this.releaseWaiter(s)
      this.rejectFor(agentId, `remote agent offline: ${agentId}`)
    }
  }

  private rejectFor(agentId: string, message: string): void {
    for (const [id, p] of this.pending) {
      if (p.agentId !== agentId) continue
      this.pending.delete(id)
      clearTimeout(p.timer)
      p.signal?.removeEventListener('abort', p.onAbort)
      p.reject(new Error(message))
    }
  }
}
