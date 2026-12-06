/**
 * Shared client-side store for the built-in GitHub ecosystem discovery plugin.
 *
 * Keeps `/discover <query>` handoffs and live GitHub Token status synchronized
 * across the side pane, focus-mode stage surface, and Settings section.
 */
import type { TuiDiscoverKind, TuiGithubTokenStatus } from '../agent/tui-host-api'
import { readPluginSettings } from '../plugin/registry'

export const DISCOVER_PLUGIN_ID = 'waw-github-discover'
export const DISCOVER_PANE_LOCAL_ID = 'github-discover'
export const DISCOVER_PANE_ID = `pane:${DISCOVER_PLUGIN_ID}:${DISCOVER_PANE_LOCAL_ID}`
export const DISCOVER_SURFACE_ID = `plugin:${DISCOVER_PLUGIN_ID}:${DISCOVER_PANE_LOCAL_ID}`

export interface DiscoverRequest {
  query: string
  kind?: TuiDiscoverKind
  seq: number
}

let seq = 0
let pendingRequest: DiscoverRequest | null = null
const requestListeners = new Set<(req: DiscoverRequest) => void>()

let cachedTokenStatus: TuiGithubTokenStatus | null = null
const tokenListeners = new Set<(status: TuiGithubTokenStatus | null) => void>()

export function defaultDiscoverKind(): TuiDiscoverKind {
  const stored = readPluginSettings(DISCOVER_PLUGIN_ID)['defaultKind']
  if (
    stored === 'all' ||
    stored === 'skill' ||
    stored === 'mcp' ||
    stored === 'plugin' ||
    stored === 'project'
  ) {
    return stored
  }
  return 'all'
}

export function requestDiscoverSearch(query: string, kind?: TuiDiscoverKind): void {
  seq += 1
  const req: DiscoverRequest = { query: query.trim(), ...(kind ? { kind } : {}), seq }
  pendingRequest = req
  for (const fn of requestListeners) fn(req)
}

export function consumePendingDiscoverRequest(): DiscoverRequest | null {
  const current = pendingRequest
  pendingRequest = null
  return current
}

export function subscribeDiscoverRequest(fn: (req: DiscoverRequest) => void): () => void {
  requestListeners.add(fn)
  return () => {
    requestListeners.delete(fn)
  }
}

export function getCachedTokenStatus(): TuiGithubTokenStatus | null {
  return cachedTokenStatus
}

export function publishTokenStatus(status: TuiGithubTokenStatus | null): void {
  cachedTokenStatus = status
  for (const fn of tokenListeners) fn(status)
}

export function subscribeTokenStatus(
  fn: (status: TuiGithubTokenStatus | null) => void,
): () => void {
  tokenListeners.add(fn)
  return () => {
    tokenListeners.delete(fn)
  }
}
