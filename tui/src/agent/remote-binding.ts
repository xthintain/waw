/**
 * Per-conversation remote workspace.
 *
 * WHY A MAP AND NOT A SINGLE VALUE
 *
 * A process used to hold ONE active remote workspace in a global. That is wrong
 * the moment two conversations run at once (the desktop runs them concurrently):
 * whichever conversation called `POST /workspace` last decided the root for every
 * run started afterwards, and a LOCAL conversation posting an empty workspace
 * cleared the remote binding out from under a remote run. The symptom was a
 * conversation whose tools fell back to the local root mid-turn.
 *
 * The store lives on `globalThis` because the remote tool plugins are evaluated
 * in their own bundle and read it without importing this module.
 */
export type ActiveWorkspace = {
  kind: 'remote'
  sshHost: string
  root: string
}

const KEY = '__wawSessionWorkspaces'

type Store = Record<string, ActiveWorkspace>
type GlobalWithStore = typeof globalThis & { [KEY]?: Store }

/** The key a session's workspace is filed under. '' is the process default. */
export function sessionWorkspaceKey(sessionId?: string | null): string {
  const id = String(sessionId ?? '').trim()
  // A brand-new conversation has no id yet; it must not inherit the previous one.
  return id === 'new' ? '' : id
}

function store(): Store {
  const holder = globalThis as GlobalWithStore
  if (!holder[KEY]) holder[KEY] = {}
  return holder[KEY]
}

/** Bind (or clear) the remote workspace of ONE conversation. */
export function setSessionWorkspace(
  sessionId: string | null | undefined,
  next: ActiveWorkspace | null,
): void {
  const map = store()
  const key = sessionWorkspaceKey(sessionId)
  if (!next) {
    delete map[key]
    return
  }
  map[key] = next
}

function valid(value: unknown): ActiveWorkspace | null {
  if (!value || typeof value !== 'object') return null
  const ws = value as Partial<ActiveWorkspace>
  if (ws.kind !== 'remote') return null
  if (!ws.sshHost || !String(ws.root).startsWith('/')) return null
  return { kind: 'remote', sshHost: String(ws.sshHost), root: String(ws.root) }
}

/** The remote workspace of one conversation (undefined session → default bucket). */
export function getSessionWorkspace(sessionId?: string | null): ActiveWorkspace | null {
  const map = store()
  const key = sessionWorkspaceKey(sessionId)
  return valid(map[key])
}

/** Drop every binding (tests, or a host restart). */
export function clearSessionWorkspaces(): void {
  ;(globalThis as GlobalWithStore)[KEY] = {}
}

/**
 * host + root → the canonical `ssh://alias/absolute/path`.
 *
 * The inverse of `parseRemoteLocation`, and the ONE spelling every caller keys
 * state by: the bridge knows a workspace as (host, root), the sidebar as a
 * project location, and a rounding difference between the two would make a
 * healthy row look unknown.
 */
export function formatRemoteLocation(sshHost: string, root: string): string | null {
  const host = String(sshHost ?? '').trim()
  const rawRoot = String(root ?? '').trim()
  if (!rawRoot) return null
  const dir = rawRoot.replace(/\/+$/, '') || '/'
  if (!host || !/^[A-Za-z0-9._-]+$/.test(host) || !dir.startsWith('/')) return null
  return `ssh://${host}${dir}`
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
  // `new URL` accepts a malformed escape (`ssh://host/%`) but decoding it throws.
  // This function's contract is "not a remote workspace → null", and a throw
  // turned a user's typo into a 500 instead of the 400 that explains the format.
  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  const root = decoded.replace(/\/+$/, '') || '/'
  if (!root.startsWith('/')) return null
  return { kind: 'remote', sshHost, root }
}
