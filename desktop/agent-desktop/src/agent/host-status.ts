/**
 * Whether the UI actually reached the TUI host.
 *
 * The shell starts the host in the background now, so "the page is up" no
 * longer implies "the host is up". Without this the first seconds look like an
 * empty (or fixture-filled) app with no explanation, and a host that never
 * comes up leaves it that way indefinitely.
 */
import { getTuiHostBase } from './tui-host-api'

export type HostPhase = 'starting' | 'connected' | 'unavailable' | 'restarting'

export interface HostStatus {
  phase: HostPhase
  /** Health attempts since the page loaded (the host may need several). */
  attempt: number
  /** Where the UI is looking, so a wrong port is diagnosable from the banner. */
  base: string
  message?: string
}

let snapshot: HostStatus = {
  phase: 'starting',
  attempt: 0,
  base: getTuiHostBase(),
}

const listeners = new Set<() => void>()

export function getHostStatus(): HostStatus {
  return snapshot
}

export function setHostStatus(patch: Partial<HostStatus>): void {
  const next = { ...snapshot, ...patch, base: getTuiHostBase() }
  if (
    next.phase === snapshot.phase &&
    next.attempt === snapshot.attempt &&
    next.message === snapshot.message &&
    next.base === snapshot.base
  ) {
    return
  }
  snapshot = next
  for (const listener of listeners) listener()
}

export function subscribeHostStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Resolve once the host has answered, or after `timeoutMs`.
 *
 * The plugin source is resolved over HTTP: doing it before the host answers
 * silently yields the bundled list only, and drop-ins installed in
 * `~/.waw/tui/plugins` stay invisible until a reload.
 */
export function whenHostReady(timeoutMs: number): Promise<boolean> {
  if (snapshot.phase === 'connected') return Promise.resolve(true)
  return new Promise((resolve) => {
    let done = false
    const finish = (ready: boolean) => {
      if (done) return
      done = true
      clearTimeout(timer)
      unsubscribe()
      resolve(ready)
    }
    const unsubscribe = subscribeHostStatus(() => {
      if (snapshot.phase === 'connected') finish(true)
    })
    const timer = setTimeout(() => finish(snapshot.phase === 'connected'), timeoutMs)
  })
}
