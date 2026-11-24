/**
 * Which shells a remote host offers, as its agent reported them in `ping`.
 *
 * The SSH bridge lives outside this TypeScript graph (it is a plugin `.mjs`
 * loaded at runtime) and cannot import this module, so both sides agree on one
 * global key — the same pattern as `__wawSessionWorkspaces`. The bridge writes
 * it right after a successful ping; the prompt and the snapshot tracker read it
 * synchronously.
 */
export type RemoteCapabilities = {
  os: 'posix' | 'windows'
  /** The shell a command runs in when the caller names none. */
  defaultShell: string
  /** Every shell this host can run, e.g. ['pwsh', 'gitbash']. */
  shells: string[]
  /** The POSIX shell's name ('' when there is none). */
  posixShell: string
  /** Can this host run the POSIX scripts (snapshots, codemap)? */
  posixScripts: boolean
}

const KEY = '__wawRemoteCapabilities'

type Store = Record<string, RemoteCapabilities>
type GlobalWithStore = typeof globalThis & { [KEY]?: Store }

export function setRemoteCapabilities(sshHost: string, caps: RemoteCapabilities): void {
  const host = String(sshHost ?? '').trim()
  if (!host) return
  const global = globalThis as GlobalWithStore
  const store = (global[KEY] ??= {})
  store[host] = caps
}

export function remoteCapabilitiesFor(
  sshHost: string | null | undefined,
): RemoteCapabilities | null {
  const host = String(sshHost ?? '').trim()
  if (!host) return null
  const global = globalThis as GlobalWithStore
  return global[KEY]?.[host] ?? null
}

/** Tests: the store outlives one case, exactly like the workspace map. */
export function clearRemoteCapabilities(): void {
  ;(globalThis as GlobalWithStore)[KEY] = {}
}
