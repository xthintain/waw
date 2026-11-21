/**
 * The netdisk half of the node-tree vitals rail: one status read per project,
 * kept fresh while the node tree is open.
 *
 * `GET /tree/netdisk/status` is local (no network I/O) but goes through the
 * same serialized bdy-core process as every other call, so this polls slowly —
 * 12s is far below the 1→128s retry backoff it is watching, and one in-flight
 * read per project means a slow host cannot pile requests up.
 *
 * The read is refcounted by `watchVitals`: the workspace mounts it, and when
 * the node tree closes the timer goes with it. Snapshots and restores also
 * nudge it (`noteTimelineChanged`), so a fresh snapshot shows up in the orbit
 * immediately instead of waiting for the next tick.
 */
import { tuiFetchNetdiskStatus } from './tui-host-api'
import type { TuiNetdiskStatus } from './tui-types'

export type VitalsEntry = {
  status: TuiNetdiskStatus | null
  loading: boolean
  error: string | null
  fetchedAt: number
  /** Highest queue depth since it drained: the progress denominator. */
  batchTotal: number
}

const POLL_MS = 12_000
const NUDGE_MS = 400

const byProject = new Map<string, VitalsEntry>()
/** Bumped per project, so a slow reply cannot overwrite a newer one. */
const generations = new Map<string, number>()
const inflight = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()
const watchers = new Map<
  string,
  { count: number; location: string; timer: ReturnType<typeof setInterval> | null }
>()
const nudgeTimers = new Map<string, ReturnType<typeof setTimeout>>()
let version = 0

function emit(): void {
  version += 1
  for (const listener of listeners) listener()
}

export function getVitalsVersion(): number {
  return version
}

export function subscribeVitals(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function vitalsState(projectId: string): VitalsEntry | null {
  return byProject.get(projectId) ?? null
}

function patch(projectId: string, next: Partial<VitalsEntry>): void {
  byProject.set(projectId, {
    status: null,
    loading: false,
    error: null,
    fetchedAt: 0,
    batchTotal: 0,
    ...byProject.get(projectId),
    ...next,
  })
  emit()
}

/** Read this project's netdisk status. Concurrent calls share one request. */
export function refreshVitals(projectId: string, location: string): Promise<void> {
  const running = inflight.get(projectId)
  if (running) return running

  if (!location.trim()) {
    patch(projectId, {
      status: null,
      loading: false,
      error: null,
      fetchedAt: Date.now(),
      batchTotal: 0,
    })
    return Promise.resolve()
  }

  const generation = (generations.get(projectId) ?? 0) + 1
  generations.set(projectId, generation)
  patch(projectId, { loading: true })

  const request = tuiFetchNetdiskStatus(location)
    .then((status) => {
      if (generations.get(projectId) !== generation) return
      const pending = Math.max(0, Math.trunc(status.sync?.pending ?? 0))
      // The denominator survives while the queue drains, then resets so a new
      // batch starts from zero.
      const previous = byProject.get(projectId)?.batchTotal ?? 0
      const batchTotal = pending === 0 ? 0 : Math.max(previous, pending)
      patch(projectId, {
        status,
        loading: false,
        error: status.ok ? null : (status.message ?? '网盘状态读取失败'),
        fetchedAt: Date.now(),
        batchTotal,
      })
    })
    .catch((error: unknown) => {
      if (generations.get(projectId) !== generation) return
      patch(projectId, {
        loading: false,
        error: error instanceof Error ? error.message : '网盘状态读取失败',
        fetchedAt: Date.now(),
      })
    })
    .finally(() => {
      // Single-flight: this is the only request for the project right now.
      inflight.delete(projectId)
    })

  inflight.set(projectId, request)
  return request
}

/** Refresh once shortly after a local mutation; coalesces a burst of them. */
export function noteTimelineChanged(projectId: string, location: string): void {
  if (!location.trim()) return
  const pending = nudgeTimers.get(projectId)
  if (pending !== undefined) clearTimeout(pending)
  nudgeTimers.set(
    projectId,
    setTimeout(() => {
      nudgeTimers.delete(projectId)
      void refreshVitals(projectId, location)
    }, NUDGE_MS),
  )
}

/**
 * Keep a project's status warm and return its unsubscribe. The interval only
 * runs while someone is watching; a hidden document skips a tick instead of
 * spending the host's single process on a screen nobody sees.
 */
export function watchVitals(projectId: string, location: string): () => void {
  const existing = watchers.get(projectId)
  if (existing) {
    existing.count += 1
    existing.location = location
  } else {
    const entry = {
      count: 1,
      location,
      timer: setInterval(() => {
        const hidden = typeof document !== 'undefined' && document.hidden
        if (!hidden) void refreshVitals(projectId, entry.location)
      }, POLL_MS),
    }
    // Do not hold a process open in tests or a headless run.
    ;(entry.timer as { unref?: () => void }).unref?.()
    watchers.set(projectId, entry)
  }
  void refreshVitals(projectId, location)

  return () => {
    const entry = watchers.get(projectId)
    if (!entry) return
    entry.count -= 1
    if (entry.count > 0) return
    if (entry.timer !== null) clearInterval(entry.timer)
    watchers.delete(projectId)
  }
}

/** Test seam: drop every timer, cache and listener. */
export function resetVitals(): void {
  for (const entry of watchers.values()) if (entry.timer !== null) clearInterval(entry.timer)
  for (const timer of nudgeTimers.values()) clearTimeout(timer)
  watchers.clear()
  nudgeTimers.clear()
  byProject.clear()
  generations.clear()
  inflight.clear()
  listeners.clear()
  version = 0
}
