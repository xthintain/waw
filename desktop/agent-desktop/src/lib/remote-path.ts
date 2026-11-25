/**
 * Remote paths in the UI: validation, canonical spelling, parent and crumbs.
 *
 * Mirrors the rules the host and the SSH bridge use
 * (`tui/src/agent/remote/flavor.ts`, `plugins/remote-os.mjs`). A remote root is
 * always forward-slash, Windows ones carry a drive letter (`C:/Users/q/w`), and
 * a drive root keeps its slash (`C:/`) — `C:` alone means that drive's current
 * directory in Windows, which is a different place.
 *
 * This copy exists because the UI bundle cannot import the host's TypeScript or
 * a plugin `.mjs`; the three test suites carry the same vectors.
 */

export type RemotePathFlavor = 'posix' | 'windows'

const DRIVE_ABS = /^[A-Za-z]:\//
const HOST = /^[A-Za-z0-9._-]+$/

export function isWindowsRemotePath(value: string): boolean {
  return DRIVE_ABS.test(
    String(value ?? '')
      .replace(/\\/g, '/')
      .trim(),
  )
}

export function remotePathFlavor(value: string): RemotePathFlavor {
  return isWindowsRemotePath(value) ? 'windows' : 'posix'
}

export function isAbsoluteRemotePath(value: string): boolean {
  const text = String(value ?? '')
    .replace(/\\/g, '/')
    .trim()
  return text.startsWith('/') || DRIVE_ABS.test(text)
}

export function normalizeRemotePath(value: string): string {
  const text = String(value ?? '')
    .replace(/\\/g, '/')
    .trim()
  if (!text) return '/'
  if (DRIVE_ABS.test(text)) {
    const drive = `${text[0]!.toUpperCase()}:`
    const rest = text.slice(2).replace(/\/+/g, '/').replace(/\/+$/, '')
    return rest ? `${drive}${rest.startsWith('/') ? '' : '/'}${rest}` : `${drive}/`
  }
  const trimmed = text.replace(/\/+$/, '')
  return trimmed || '/'
}

export function joinRemotePath(base: string, name: string): string {
  const root = normalizeRemotePath(base)
  const child = String(name ?? '').replace(/^\/+/, '')
  if (!child) return root
  return root.endsWith('/') ? `${root}${child}` : `${root}/${child}`
}

/** The drive a Windows path sits on (`D:`), or '' for a POSIX path. */
export function remoteDriveOf(value: string): string {
  const path = normalizeRemotePath(value)
  return isWindowsRemotePath(path) ? path.slice(0, 2) : ''
}

/** The parent directory, or null at a filesystem root. */
export function parentRemotePath(value: string): string | null {
  const path = normalizeRemotePath(value)
  if (remotePathFlavor(path) === 'windows') {
    const drive = path.slice(0, 2)
    if (path === `${drive}/`) return null
    const rest = path.slice(3)
    const cut = rest.lastIndexOf('/')
    return cut < 0 ? `${drive}/` : `${drive}/${rest.slice(0, cut)}`
  }
  if (path === '/') return null
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

/** Breadcrumbs including the root, each with the absolute path it opens. */
export function remoteCrumbs(value: string): { label: string; path: string }[] {
  const path = normalizeRemotePath(value)
  if (remotePathFlavor(path) === 'windows') {
    const drive = path.slice(0, 2)
    const parts = path.slice(3).split('/').filter(Boolean)
    const crumbs = [{ label: drive, path: `${drive}/` }]
    parts.forEach((part, index) => {
      crumbs.push({ label: part, path: `${drive}/${parts.slice(0, index + 1).join('/')}` })
    })
    return crumbs
  }
  const parts = path.split('/').filter(Boolean)
  const crumbs = [{ label: '/', path: '/' }]
  parts.forEach((part, index) => {
    crumbs.push({ label: part, path: `/${parts.slice(0, index + 1).join('/')}` })
  })
  return crumbs
}

/**
 * (host, root) → `ssh://host/<root>`, the ONE spelling projects are stored by.
 * Mirrors `formatRemoteLocation` in `tui/src/agent/session-workspace.ts`.
 */
export function formatRemoteLocation(host: string, root: string): string | null {
  const name = String(host ?? '').trim()
  const raw = String(root ?? '').trim()
  if (!name || !HOST.test(name) || !isAbsoluteRemotePath(raw)) return null
  const dir = normalizeRemotePath(raw)
  return dir.startsWith('/') ? `ssh://${name}${dir}` : `ssh://${name}/${dir}`
}
