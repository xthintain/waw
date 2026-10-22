/** Active remote workspace for the desktop host. Shared via globalThis so the remote-agent plugin can read it without a cross-bundle import. */

export type ActiveWorkspace = {
  kind: 'remote'
  sshHost: string
  root: string
}

const KEY = '__wawActiveWorkspace'

type GlobalWithWorkspace = typeof globalThis & { [KEY]?: ActiveWorkspace | null }

export function setActiveWorkspace(next: ActiveWorkspace | null): void {
  ;(globalThis as GlobalWithWorkspace)[KEY] = next
}

export function getActiveWorkspace(): ActiveWorkspace | null {
  const value = (globalThis as GlobalWithWorkspace)[KEY]
  if (!value || value.kind !== 'remote') return null
  if (!value.sshHost || !value.root.startsWith('/')) return null
  return value
}

/** `ssh://alias/absolute/path` → host + remote root. Anything else is not a remote workspace. */
export function parseRemoteLocation(location: string): ActiveWorkspace | null {
  const raw = location.trim()
  if (!raw.startsWith('ssh://')) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const sshHost = url.hostname
  if (!sshHost || !/^[A-Za-z0-9._-]+$/.test(sshHost)) return null
  const root = decodeURIComponent(url.pathname).replace(/\/+$/, '') || '/'
  if (!root.startsWith('/')) return null
  return { kind: 'remote', sshHost, root }
}
