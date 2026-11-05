// feed/parallel/resource-locks.ts — in-process named leases.
//
// Two instances serve two very different jobs:
//   · the write mutex holds `file:<path>` for the duration of one tool call;
//   · the claim table holds the same resource for minutes, so another child
//     knows the file is in use before it opens it.
//
// A main-session request always wins. Only children can be preempted, and a
// preempted child is told through `onPreempt` so its next turn re-reads the
// file instead of overwriting the main session's work.

export type LockOwner = { kind: 'main' | 'parallel'; sessionId: string }

export interface LockLease {
  resource: string
  owner: LockOwner
  release(): void
}

export interface LockHolderView {
  resource: string
  owner: LockOwner
  since: number
  ttlMs?: number
}

interface Holder {
  owner: LockOwner
  since: number
  ttlMs?: number
  count: number
  timer?: NodeJS.Timeout
}

interface Waiter {
  owner: LockOwner
  resolve: (lease: LockLease) => void
  reject: (err: Error) => void
  timer?: NodeJS.Timeout
  signal?: AbortSignal
  onAbort?: () => void
}

const DEFAULT_WAIT_MS = 10 * 60_000

function sameOwner(a: LockOwner, b: LockOwner): boolean {
  return a.kind === b.kind && a.sessionId === b.sessionId
}

export class ResourceLocks {
  private readonly held = new Map<string, Holder>()
  private readonly queues = new Map<string, Waiter[]>()

  constructor(
    private readonly hooks: {
      /** A child lost a lease to the main session; tell its conversation. */
      onPreempt?: (resource: string, previous: LockOwner) => void
    } = {},
  ) {}

  holder(resource: string): LockHolderView | null {
    const h = this.held.get(resource)
    if (!h) return null
    return { resource, owner: h.owner, since: h.since, ...(h.ttlMs ? { ttlMs: h.ttlMs } : {}) }
  }

  /** Is `resource` held by a conversation other than this one? */
  heldByOther(resource: string, owner: LockOwner): boolean {
    const h = this.held.get(resource)
    return Boolean(h && !sameOwner(h.owner, owner))
  }

  /** Whether this exact owner holds the resource (a re-entrant acquire). */
  heldBy(resource: string, owner: LockOwner): boolean {
    const h = this.held.get(resource)
    return Boolean(h && sameOwner(h.owner, owner))
  }

  snapshot(): LockHolderView[] {
    return [...this.held.entries()].map(([resource, h]) => ({
      resource,
      owner: h.owner,
      since: h.since,
      ...(h.ttlMs ? { ttlMs: h.ttlMs } : {}),
    }))
  }

  /**
   * Acquire a lease. Resolves immediately for the same owner (re-entrant), for
   * a free resource, or when a main-session request preempts a child. Otherwise
   * queues FIFO and honours the signal/timeout.
   */
  acquire(
    resource: string,
    owner: LockOwner,
    opts: { signal?: AbortSignal; waitMs?: number; ttlMs?: number } = {},
  ): Promise<LockLease> {
    const existing = this.held.get(resource)
    if (!existing || sameOwner(existing.owner, owner)) {
      if (existing) {
        existing.count += 1
        return Promise.resolve(this.leaseFor(resource, owner))
      }
      this.grant(resource, owner, opts.ttlMs)
      return Promise.resolve(this.leaseFor(resource, owner))
    }
    // Main never waits for a child. The child's lease is revoked and its run is
    // told at the next turn.
    if (owner.kind === 'main' && existing.owner.kind === 'parallel') {
      this.revoke(resource, 'preempted by the main session')
      this.grant(resource, owner, opts.ttlMs)
      return Promise.resolve(this.leaseFor(resource, owner))
    }
    if (opts.signal?.aborted) {
      return Promise.reject(new Error(`aborted while waiting for ${resource}`))
    }
    if (owner.kind === 'parallel') {
      // A child can starve behind another child; report the fact so the UI and
      // the model see "waiting" rather than an apparently hung tool.
    }
    const waitMs = opts.waitMs ?? DEFAULT_WAIT_MS
    return new Promise<LockLease>((resolve, reject) => {
      const waiter: Waiter = { owner, resolve, reject, signal: opts.signal }
      const queue = this.queues.get(resource) ?? []
      queue.push(waiter)
      this.queues.set(resource, queue)
      if (waitMs > 0) {
        waiter.timer = setTimeout(() => {
          this.removeWaiter(resource, waiter)
          reject(new Error(`timed out after ${Math.round(waitMs / 1000)}s waiting for ${resource}`))
        }, waitMs)
        waiter.timer.unref?.()
      }
      if (opts.signal) {
        waiter.onAbort = () => {
          this.removeWaiter(resource, waiter)
          reject(new Error(`aborted while waiting for ${resource}`))
        }
        opts.signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
    })
  }

  release(resource: string, owner: LockOwner): void {
    const h = this.held.get(resource)
    if (!h || !sameOwner(h.owner, owner)) return
    h.count -= 1
    if (h.count > 0) return
    this.revoke(resource, 'released')
    this.drain(resource)
  }

  /** Release everything this conversation holds or is waiting for. */
  releaseAll(sessionId: string): void {
    for (const [resource, h] of [...this.held]) {
      if (h.owner.sessionId === sessionId) {
        this.revoke(resource, 'run ended')
        this.drain(resource)
      }
    }
    for (const [resource, queue] of [...this.queues]) {
      for (const waiter of [...queue]) {
        if (waiter.owner.sessionId === sessionId) {
          this.removeWaiter(resource, waiter)
          waiter.reject(new Error('run ended while waiting for a lock'))
        }
      }
    }
  }

  private leaseFor(resource: string, owner: LockOwner): LockLease {
    let released = false
    return {
      resource,
      owner,
      release: () => {
        if (released) return
        released = true
        this.release(resource, owner)
      },
    }
  }

  private grant(resource: string, owner: LockOwner, ttlMs?: number): void {
    const holder: Holder = {
      owner,
      since: Date.now(),
      count: 1,
      ...(ttlMs ? { ttlMs } : {}),
    }
    if (ttlMs) {
      holder.timer = setTimeout(() => {
        const cur = this.held.get(resource)
        if (cur !== holder) return
        this.revoke(resource, 'lease expired')
        this.drain(resource)
      }, ttlMs)
      holder.timer.unref?.()
    }
    this.held.set(resource, holder)
  }

  private revoke(resource: string, reason: string): void {
    const holder = this.held.get(resource)
    if (!holder) return
    if (holder.timer) clearTimeout(holder.timer)
    this.held.delete(resource)
    if (holder.owner.kind === 'parallel' && reason === 'preempted by the main session') {
      this.hooks.onPreempt?.(resource, holder.owner)
    }
  }

  private drain(resource: string): void {
    if (this.held.has(resource)) return
    const queue = this.queues.get(resource)
    if (!queue || queue.length === 0) return
    while (queue.length > 0) {
      const waiter = queue.shift()!
      if (waiter.timer) clearTimeout(waiter.timer)
      if (waiter.signal && waiter.onAbort) {
        waiter.signal.removeEventListener('abort', waiter.onAbort)
      }
      if (waiter.signal?.aborted) continue
      this.grant(resource, waiter.owner)
      waiter.resolve(this.leaseFor(resource, waiter.owner))
      return
    }
  }

  private removeWaiter(resource: string, waiter: Waiter): void {
    const queue = this.queues.get(resource)
    if (!queue) return
    const index = queue.indexOf(waiter)
    if (index >= 0) queue.splice(index, 1)
    if (queue.length === 0) this.queues.delete(resource)
    if (waiter.timer) clearTimeout(waiter.timer)
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
  }
}
