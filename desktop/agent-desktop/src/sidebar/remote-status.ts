/**
 * The remote-agent status mirror the sidebar draws from.
 *
 * One global subscription, one serial probe queue: the host owns the truth (it
 * holds the SSH children), this module only mirrors what it hears and asks it
 * to open a workspace when the user opens the row. Nothing here polls — an agent
 * that dies arrives as a `remote_agent` SSE frame.
 *
 * The snapshot object is replaced, never mutated, because `useSyncExternalStore`
 * compares by identity.
 */
import { useSyncExternalStore } from 'react'
import { getTuiHostBase, isTuiHostConnected, subscribeTuiHost } from '../agent/tui-host-api'
import {
  canonicalRemoteLocation,
  parseRemoteAgentEvent,
  remoteDotState,
  shouldReplaceHealth,
  type RemoteAgentHealth,
  type RemoteDotState,
} from './remote-status-core'

export type RemoteStatusSnapshot = {
  /** Bumped on every change; lets effects depend on "something moved". */
  revision: number
  statuses: ReadonlyMap<string, RemoteAgentHealth>
  probing: ReadonlySet<string>
  /** Bumped when the host connects/disconnects, so open rows re-probe. */
  connectionEpoch: number
}

/** Re-opening a row within this window reuses the last answer. */
const PROBE_COOLDOWN_MS = 5_000
/** Longer than the host's 25s probe timeout: the host decides, not the client. */
const PROBE_CLIENT_TIMEOUT_MS = 35_000

let statuses = new Map<string, RemoteAgentHealth>()
let probing = new Set<string>()
let connectionEpoch = 0
let snapshot: RemoteStatusSnapshot = { revision: 0, statuses, probing, connectionEpoch }

const listeners = new Set<() => void>()

function publish(): void {
  snapshot = { revision: snapshot.revision + 1, statuses, probing, connectionEpoch }
  for (const listener of listeners) listener()
}

export function getRemoteStatusSnapshot(): RemoteStatusSnapshot {
  return snapshot
}

export function subscribeRemoteStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setHealth(location: string, health: RemoteAgentHealth): void {
  const key = canonicalRemoteLocation(location)
  if (!key || !shouldReplaceHealth(statuses.get(key), health)) return
  const next = new Map(statuses)
  next.set(key, health)
  statuses = next
  if (probing.has(key)) {
    const nextProbing = new Set(probing)
    nextProbing.delete(key)
    probing = nextProbing
  }
  publish()
}

function setProbing(key: string, on: boolean): void {
  if (probing.has(key) === on) return
  const next = new Set(probing)
  if (on) next.add(key)
  else next.delete(key)
  probing = next
  publish()
}

function clearAll(): void {
  statuses = new Map()
  probing = new Set()
  lastProbeAt.clear()
  publish()
}

/** The host went away: every dot is unknown, which is drawn grey. */
function forgetEverything(): void {
  clearAll()
  connectionEpoch += 1
  publish()
}

export async function hydrateRemoteStatus(): Promise<void> {
  try {
    const res = await fetch(`${getTuiHostBase()}/remote/workspaces/status`)
    if (!res.ok) return
    const body = (await res.json()) as { statuses?: unknown[] }
    for (const item of body.statuses ?? []) {
      const parsed = parseRemoteAgentEvent({ ...(item as object), type: 'remote_agent' })
      if (parsed) setHealth(parsed.location, parsed.health)
    }
  } catch {
    /* host may be down; leave the dots as they are */
  }
}

let subscribed = false

/**
 * Subscribe to the host's health frames, once per app lifetime.
 *
 * The returned function is the unsubscribe; it is idempotent and mainly exists
 * so tests can start from a clean slate.
 */
export function ensureRemoteStatusSync(): () => void {
  if (subscribed) return () => {}
  subscribed = true
  const off = subscribeTuiHost({
    onEvent: (event) => {
      const parsed = parseRemoteAgentEvent(event)
      if (parsed) setHealth(parsed.location, parsed.health)
    },
    onStatus: (connected) => {
      connectionEpoch += 1
      if (connected) {
        publish()
        void hydrateRemoteStatus()
      } else {
        forgetEverything()
      }
    },
  })
  if (isTuiHostConnected()) void hydrateRemoteStatus()
  return () => {
    off()
    subscribed = false
  }
}

const lastProbeAt = new Map<string, number>()
const queue: string[] = []
const queued = new Set<string>()
const inFlight = new Set<string>()
let draining = false

/**
 * Ask the host to open (or reuse) one workspace's agent.
 *
 * Probes are serial on purpose: expanding three projects must not open three SSH
 * connections at once. Duplicates and quick re-opens are dropped here, not in
 * the caller.
 */
export function requestRemoteProbe(location: string): void {
  const key = canonicalRemoteLocation(location)
  if (!key || !isTuiHostConnected()) return
  if (inFlight.has(key) || queued.has(key)) return
  const last = lastProbeAt.get(key) ?? 0
  if (Date.now() - last < PROBE_COOLDOWN_MS) return
  queue.push(key)
  queued.add(key)
  void drain()
}

async function drain(): Promise<void> {
  if (draining) return
  draining = true
  try {
    while (queue.length > 0) {
      const key = queue.shift()!
      queued.delete(key)
      inFlight.add(key)
      setProbing(key, true)
      try {
        await probeOne(key)
      } finally {
        inFlight.delete(key)
        lastProbeAt.set(key, Date.now())
      }
    }
  } finally {
    draining = false
  }
}

async function probeOne(key: string): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_CLIENT_TIMEOUT_MS)
  try {
    const res = await fetch(`${getTuiHostBase()}/remote/workspaces/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ location: key }),
      signal: controller.signal,
    })
    const body = (await res.json().catch(() => null)) as {
      location?: unknown
      state?: unknown
      error?: unknown
      at?: unknown
      message?: unknown
    } | null
    if (!res.ok) {
      const message =
        typeof body?.message === 'string' ? body.message : `远程探测失败（HTTP ${res.status}）`
      setHealth(key, { state: 'error', error: message, at: Date.now() })
      return
    }
    const parsed = parseRemoteAgentEvent({
      type: 'remote_agent',
      location: body?.location ?? key,
      state: body?.state,
      error: body?.error,
      at: body?.at ?? Date.now(),
    })
    if (parsed) setHealth(parsed.location, parsed.health)
    else setHealth(key, { state: 'error', error: '探测返回了无法识别的结果', at: Date.now() })
  } catch (err) {
    if (!isTuiHostConnected()) {
      // The host is gone, not the remote: an unknown dot is grey, not red.
      forgetEverything()
      return
    }
    setHealth(key, {
      state: 'error',
      error: err instanceof Error ? err.message : String(err),
      at: Date.now(),
    })
  } finally {
    clearTimeout(timer)
    setProbing(key, false)
  }
}

export function useRemoteStatus(): RemoteStatusSnapshot {
  return useSyncExternalStore(
    subscribeRemoteStatus,
    getRemoteStatusSnapshot,
    getRemoteStatusSnapshot,
  )
}

/** Dot state for one project row; `open` is the sidebar's expansion flag. */
export function useRemoteDot(
  location: string,
  open: boolean,
): { state: RemoteDotState; health?: RemoteAgentHealth; connectionEpoch: number } {
  const view = useRemoteStatus()
  const key = canonicalRemoteLocation(location)
  const health = key ? view.statuses.get(key) : undefined
  const probing = key ? view.probing.has(key) : false
  return {
    state: remoteDotState(health, probing, open),
    connectionEpoch: view.connectionEpoch,
    ...(health ? { health } : {}),
  }
}

/** Tests only. */
export function resetRemoteStatusStore(): void {
  statuses = new Map()
  probing = new Set()
  connectionEpoch = 0
  lastProbeAt.clear()
  queue.length = 0
  queued.clear()
  inFlight.clear()
  draining = false
  publish()
}
