/**
 * Pure rules for the remote project's status dot.
 *
 * Kept away from the store and from React so the four states, the key spelling
 * and the SSE validation can be unit-tested in a node environment (the desktop
 * vitest config does not render components).
 */
import { normalizeRemotePath } from '../lib/remote-path'

export type RemoteAgentHealth = { state: 'ok' | 'error'; error?: string; at: number }

/**
 * off      — the row is collapsed, or the host has nothing to say yet
 * probing  — opened, probe in flight
 * ok       — the remote agent answered
 * error    — the probe failed, or an observed agent exited
 */
export type RemoteDotState = 'off' | 'probing' | 'ok' | 'error'

const HOST = /^[A-Za-z0-9._-]+$/

/**
 * `ssh://alias/absolute/path` → the one spelling both sides key by.
 *
 * Mirrors `formatRemoteLocation` in `tui/src/agent/session-workspace.ts`: the host
 * keys health by (host, root), the sidebar by project location, and a trailing
 * slash on either side must not split them into two entries.
 */
export function canonicalRemoteLocation(location: string): string | null {
  const raw = String(location ?? '').trim()
  if (!raw.toLowerCase().startsWith('ssh://')) return null
  const rest = raw.slice('ssh://'.length)
  const slash = rest.indexOf('/')
  const host = slash < 0 ? rest : rest.slice(0, slash)
  if (!HOST.test(host)) return null
  const path = slash < 0 ? '/' : rest.slice(slash)
  // `ssh://win/C:/Users/q` carries one separator before the drive letter;
  // strip it so the canonical spelling matches `formatRemoteLocation`.
  const bare = path.startsWith('/') && /^[A-Za-z]:\//.test(path.slice(1)) ? path.slice(1) : path
  const root = normalizeRemotePath(bare)
  return root.startsWith('/') ? `ssh://${host}${root}` : `ssh://${host}/${root}`
}

/**
 * What the dot should show.
 *
 * A known health value wins over `probing`: re-opening a row whose agent is
 * already known healthy must not flash grey while the confirmatory probe runs.
 * Only `open` can force it off — a collapsed row never advertises liveness.
 */
export function remoteDotState(
  health: RemoteAgentHealth | undefined,
  probing: boolean,
  open: boolean,
): RemoteDotState {
  if (!open) return 'off'
  if (health) return health.state === 'ok' ? 'ok' : 'error'
  return probing ? 'probing' : 'off'
}

/** Keep the freshest observation; equal timestamps are last-writer-wins. */
export function shouldReplaceHealth(
  prev: RemoteAgentHealth | undefined,
  next: RemoteAgentHealth,
): boolean {
  return !prev || next.at >= prev.at
}

/** Validate a host-pushed `remote_agent` frame before it reaches the store. */
export function parseRemoteAgentEvent(
  event: unknown,
): { location: string; health: RemoteAgentHealth } | null {
  if (!event || typeof event !== 'object') return null
  const record = event as Record<string, unknown>
  if (record.type !== 'remote_agent') return null
  if (record.state !== 'ok' && record.state !== 'error') return null
  const location = canonicalRemoteLocation(String(record.location ?? ''))
  if (!location) return null
  const at = Number(record.at)
  if (!Number.isFinite(at)) return null
  const health: RemoteAgentHealth = { state: record.state, at }
  if (typeof record.error === 'string' && record.error.trim()) health.error = record.error.trim()
  return { location, health }
}

export function remoteMarkTitle(state: RemoteDotState, health?: RemoteAgentHealth): string {
  switch (state) {
    case 'ok':
      return '远程 agent 已连接'
    case 'probing':
      return '正在连接远程 agent…'
    case 'error':
      return `远程 agent 异常：${health?.error ?? '未知原因'}`
    default:
      return '远程工作区（未打开）'
  }
}
