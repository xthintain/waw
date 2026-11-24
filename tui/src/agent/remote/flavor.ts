/**
 * Remote host OS rules for the host side.
 *
 * Mirror of `desktop/agent-desktop/src/plugins/remote-os.mjs` (the SSH bridge): the host
 * cannot import a plugin .mjs at build time and the plugin cannot import TypeScript, so
 * the rules live in both places and the two test suites share vectors. Keep them in sync.
 *
 * A remote root is ALWAYS written with forward slashes, even on Windows
 * (`C:/Users/qthin/ws`) — see the plugin copy for why.
 */

export type RemoteFlavor = 'posix' | 'windows'

const DRIVE_ABS = /^[A-Za-z]:\//

export function toForwardSlashes(value: unknown): string {
  return String(value ?? '').replace(/\\/g, '/')
}

/** `C:/x` or `c:\x`; `C:` alone is not a root (Windows reads it as that drive's cwd). */
export function isWindowsRoot(value: unknown): boolean {
  return DRIVE_ABS.test(toForwardSlashes(value).trim())
}

export function remoteFlavorOf(root: unknown): RemoteFlavor {
  return isWindowsRoot(root) ? 'windows' : 'posix'
}

export function isAbsoluteRemoteRoot(value: unknown): boolean {
  const text = toForwardSlashes(value).trim()
  return text.startsWith('/') || DRIVE_ABS.test(text)
}

/**
 * Canonical spelling: forward slashes, trailing slashes removed, drive letter upper-case.
 *
 * A drive root keeps its slash (`C:/`) — `C:` means "this drive's current directory" in
 * Windows, which is a different place.
 */
export function normalizeRemoteRoot(root: unknown): string {
  const text = toForwardSlashes(root).trim()
  if (!text) return '/'
  if (DRIVE_ABS.test(text)) {
    const drive = `${text[0]!.toUpperCase()}:`
    const rest = text.slice(2).replace(/\/+/g, '/').replace(/\/+$/, '')
    return rest ? `${drive}${rest.startsWith('/') ? '' : '/'}${rest}` : `${drive}/`
  }
  const trimmed = text.replace(/\/+$/, '')
  return trimmed || '/'
}

/** Where the directory browser starts when no path is given. */
export function browseRoot(flavor: RemoteFlavor): string {
  return flavor === 'windows' ? 'C:/' : '/'
}

/** Does `path` sit at or below `root`? Windows compares without case. */
export function remotePathInside(
  root: string,
  path: string,
  flavor: RemoteFlavor = remoteFlavorOf(root),
): boolean {
  const r = normalizeRemoteRoot(root)
  const p = normalizeRemoteRoot(path)
  if (flavor === 'windows') {
    const rr = r.toLowerCase()
    const pp = p.toLowerCase()
    return pp === rr || (rr.endsWith('/') ? pp.startsWith(rr) : pp.startsWith(`${rr}/`))
  }
  return p === r || r === '/' || p.startsWith(`${r}/`)
}

export function sameRemotePath(
  a: string,
  b: string,
  flavor: RemoteFlavor = remoteFlavorOf(a),
): boolean {
  const left = normalizeRemoteRoot(a)
  const right = normalizeRemoteRoot(b)
  return flavor === 'windows' ? left.toLowerCase() === right.toLowerCase() : left === right
}

/** `base` + `name`, keeping drive roots (`C:/` + `x` → `C:/x`). */
export function joinRemotePath(base: string, name: string): string {
  const root = normalizeRemoteRoot(base)
  const child = String(name ?? '').replace(/^\/+/, '')
  if (!child) return root
  return root.endsWith('/') ? `${root}${child}` : `${root}/${child}`
}

/** PowerShell single-quote: doubling `'` is the language's own escape. */
export function psQuote(value: string): string {
  return `'${String(value ?? '').replace(/'/g, "''")}'`
}
