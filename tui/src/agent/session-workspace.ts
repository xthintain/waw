/**
 * Per-conversation workspace binding.
 *
 * WHY A MAP AND NOT A SINGLE VALUE
 *
 * A process used to hold ONE active workspace in a global. That is wrong the
 * moment two conversations run at once (the desktop runs them concurrently):
 * whichever conversation bound last decided the root for every run started
 * afterwards, and clearing one conversation's binding cleared it out from under
 * a run in another. The symptom was a conversation whose tools fell back to
 * another project's root mid-turn.
 *
 * A local project has the same problem: the desktop sidebar lists one project
 * per directory, so "the host's cwd" cannot be the root of all of them. Local
 * bindings therefore live here too, filed under the same session key.
 *
 * The store lives on `globalThis` because the remote tool plugins are evaluated
 * in their own bundle and read it without importing this module.
 */
import { isAbsoluteRemoteRoot, normalizeRemoteRoot, toForwardSlashes } from './remote/flavor.js'

export type RemoteWorkspace = {
  kind: 'remote'
  sshHost: string
  root: string
}

export type LocalWorkspace = {
  kind: 'local'
  root: string
}

export type ActiveWorkspace = RemoteWorkspace | LocalWorkspace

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

/** A local binding's root. Absolute and normalized by the caller. */
export function localWorkspace(root: string): LocalWorkspace {
  return { kind: 'local', root }
}

/**
 * A host uses this to mirror the map into durable storage. It is installed by
 * the HTTP host (meta.sqlite) and absent in the CLI/tests, where the map is
 * process-local by design.
 */
type PersistBinding = (sessionId: string, next: ActiveWorkspace | null) => void
let persistBinding: PersistBinding | null = null

export function setWorkspacePersister(handler: PersistBinding | null): void {
  persistBinding = handler
}

/** Replace the whole map (host boot: bindings outlive a host restart). */
export function hydrateSessionWorkspaces(
  rows: Iterable<{ sessionId: string; binding: ActiveWorkspace }>,
): number {
  const map = store()
  let loaded = 0
  for (const row of rows) {
    const binding = valid(row.binding)
    if (!binding || !row.sessionId) continue
    map[row.sessionId] = binding
    loaded += 1
  }
  return loaded
}

/** Bind (or clear) the workspace of ONE conversation. */
export function setSessionWorkspace(
  sessionId: string | null | undefined,
  next: ActiveWorkspace | null,
): void {
  const map = store()
  const key = sessionWorkspaceKey(sessionId)
  if (!next) {
    delete map[key]
  } else {
    map[key] = next
  }
  // The process-default bucket ('') is not a conversation, so there is nothing
  // in the meta table for it.
  if (key) persistBinding?.(key, next)
}

function valid(value: unknown): ActiveWorkspace | null {
  if (!value || typeof value !== 'object') return null
  const ws = value as Partial<ActiveWorkspace>
  if (ws.kind === 'local') {
    const root = String(ws.root ?? '')
    return root ? { kind: 'local', root } : null
  }
  if (ws.kind !== 'remote') return null
  const root = String(ws.root ?? '')
  if (!ws.sshHost || !isAbsoluteRemoteRoot(root)) return null
  return { kind: 'remote', sshHost: String(ws.sshHost), root: normalizeRemoteRoot(root) }
}

/** The workspace of one conversation (undefined session → default bucket). */
export function getSessionWorkspace(sessionId?: string | null): ActiveWorkspace | null {
  const map = store()
  const key = sessionWorkspaceKey(sessionId)
  return valid(map[key])
}

/** The remote binding of one conversation; a local binding is not remote. */
export function getRemoteWorkspace(sessionId?: string | null): RemoteWorkspace | null {
  const bound = getSessionWorkspace(sessionId)
  return bound?.kind === 'remote' ? bound : null
}

/**
 * The root a conversation's prompt and tool calls name.
 *
 * Either kind qualifies: a remote binding's root is the path the model must
 * write, and the remote stage is what turns those calls into RPC.
 */
export function boundRootFor(sessionId: string | null | undefined, fallback: string): string {
  return getSessionWorkspace(sessionId)?.root || fallback
}

/**
 * The root a conversation's LOCAL tools run in.
 *
 * A remote binding's root is a path ON THE OTHER HOST: a handler that ran
 * locally with it would shell out into a directory that does not exist here, so
 * remote conversations keep `fallback` and let their routing stage take over.
 */
export function localRootFor(sessionId: string | null | undefined, fallback: string): string {
  const bound = getSessionWorkspace(sessionId)
  return bound?.kind === 'local' ? bound.root : fallback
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
  if (!host || !/^[A-Za-z0-9._-]+$/.test(host) || !isAbsoluteRemoteRoot(rawRoot)) return null
  const dir = normalizeRemoteRoot(rawRoot)
  // POSIX roots already start with `/`; a Windows root (`C:/Users/…`) needs one
  // separator between host and path so the URL stays `ssh://host/<root>`.
  return dir.startsWith('/') ? `ssh://${host}${dir}` : `ssh://${host}/${dir}`
}

/** `ssh://alias/absolute/path` → host + remote root. Anything else is not a remote workspace. */
export function parseRemoteLocation(location: string): RemoteWorkspace | null {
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
  // `URL.pathname` always starts with `/`; a Windows drive root is written
  // `ssh://host/C:/Users/…` and must lose exactly that one separator.
  const withSlashes = toForwardSlashes(decoded)
  const bare =
    withSlashes.startsWith('/') && /^[A-Za-z]:\//.test(withSlashes.slice(1))
      ? withSlashes.slice(1)
      : withSlashes
  if (!isAbsoluteRemoteRoot(bare)) return null
  return { kind: 'remote', sshHost, root: normalizeRemoteRoot(bare) }
}
