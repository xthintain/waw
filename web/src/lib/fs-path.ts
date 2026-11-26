/**
 * Local filesystem path helpers that work on POSIX and Windows.
 *
 * The directory picker used to assume `/`, which made `C:\...` unusable:
 * absolute-path checks rejected it and every navigation step split on the
 * wrong separator. These helpers keep the user's own spelling (a Windows path
 * stays a Windows path) while parsing both separators.
 *
 * Kept byte-compatible with `desktop/agent-desktop/src/lib/fs-path.ts`; the two
 * packages cannot share source (separate build chains), so both sides ship the
 * same cases in their own tests.
 */

/** `/x`, `C:\x`, `C:/x` and UNC `\\server\share` are absolute. */
export function isAbsoluteFsPath(raw: string): boolean {
  const path = raw.trim()
  if (!path) return false
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

export function isWindowsFsPath(raw: string): boolean {
  const path = raw.trim()
  return /^[A-Za-z]:([\\/]|$)/.test(path) || path.startsWith('\\\\')
}

/** A drive root (`C:\`, `C:/`, `C:`) or a POSIX `/`. */
function isFsRoot(path: string): boolean {
  return path === '/' || /^[A-Za-z]:[\\/]?$/.test(path) || /^\\\\[^\\/]+[\\/][^\\/]+$/.test(path)
}

function sepOf(path: string): string {
  return path.includes('\\') && !path.includes('/') ? '\\' : '/'
}

/** Drop trailing separators but keep the root itself (`/`, `C:\`). */
export function trimTrailingSep(raw: string): string {
  const path = raw.trim()
  if (!path) return path
  if (path === '/') return path
  if (/^[A-Za-z]:[\\/]?$/.test(path)) return `${path.slice(0, 2)}${sepOf(path)}`
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed || sepOf(path)
}

/** Parent directory, or `null` at a filesystem root. */
export function parentFsPath(raw: string): string | null {
  const path = trimTrailingSep(raw)
  if (!path || isFsRoot(path)) return null
  if (isWindowsFsPath(path)) {
    const index = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'))
    if (index < 0) return null
    // Never return a bare drive letter: `C:` means "current dir on C:".
    if (index === 2 && /^[A-Za-z]:/.test(path)) return `${path.slice(0, 2)}\\`
    const parent = path.slice(0, index)
    return parent || null
  }
  const index = path.lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}

/** `joinPath('/a', 'b') → '/a/b'`, `joinPath('C:\\a', 'b') → 'C:\\a\\b'`. */
export function joinFsPath(base: string, name: string): string {
  const root = trimTrailingSep(base)
  if (!root) return name
  if (root === '/') return `/${name}`
  if (/^[A-Za-z]:[\\/]$/.test(root)) return `${root}${name}`
  return `${root}${sepOf(root)}${name}`
}

/** Last path segment; a drive root reports the drive (`C:`). */
export function fsPathName(raw: string): string {
  const path = trimTrailingSep(raw)
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? 'project'
}

/**
 * Breadcrumb trail for a local path, root first. Unlike the remote trail this
 * knows every root Windows has (one per drive) instead of assuming `/`.
 */
export function localFsCrumbs(raw: string): { label: string; path: string }[] {
  const path = trimTrailingSep(raw)
  if (!path) return []
  if (path.startsWith('/')) {
    const parts = path.split('/').filter(Boolean)
    return [
      { label: '/', path: '/' },
      ...parts.map((part, index) => ({
        label: part,
        path: `/${parts.slice(0, index + 1).join('/')}`,
      })),
    ]
  }
  const drive = /^([A-Za-z]:)/.exec(path)?.[1]
  if (drive) {
    const parts = path
      .slice(2)
      .split(/[\\/]+/)
      .filter(Boolean)
    const root = `${drive}\\`
    return [
      { label: root, path: root },
      ...parts.map((part, index) => ({
        label: part,
        path: `${root}${parts.slice(0, index + 1).join('\\')}`,
      })),
    ]
  }
  if (path.startsWith('\\\\')) {
    const parts = path
      .slice(2)
      .split(/[\\/]+/)
      .filter(Boolean)
    const share = parts.slice(0, 2).join('\\')
    if (!share) return []
    const root = `\\\\${share}`
    return [
      { label: root, path: root },
      ...parts.slice(2).map((part, index) => ({
        label: part,
        path: `${root}\\${parts.slice(2, index + 3).join('\\')}`,
      })),
    ]
  }
  return []
}
