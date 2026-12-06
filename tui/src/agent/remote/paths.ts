/**
 * Remote path rules, shared by the router and its adapters.
 *
 * Kept apart from `routing.ts` so the adapter table can import them without the
 * router importing the adapters it dispatches to.
 *
 * The remote host may be POSIX (`/data/ws`) or Windows (`C:/Users/alice/ws`). The
 * flavor follows the root's spelling (see `flavor.ts`); a Windows root is compared
 * without case and keeps its drive letter, so `c:/ws` and `C:/WS` name one place.
 */
import {
  isAbsoluteRemoteRoot,
  normalizeRemoteRoot,
  remoteFlavorOf,
  remotePathInside,
  sameRemotePath,
  toForwardSlashes,
  type RemoteFlavor,
} from './flavor.js'

export type { RemoteFlavor }
export { normalizeRemoteRoot, remoteFlavorOf }

/**
 * Roots a remote-bound conversation may touch.
 *
 * The desktop bridge starts every worker with `--workspace <root>` and no extra
 * `--root`, so the session's binding is the whole set. (The web runtime's
 * operator-configured extra roots never reach this router.)
 */
export function remoteRoots(fallback: string): string[] {
  return [fallback]
}

/**
 * Resolve a model-supplied path the way the worker would: relative to its
 * default root, normalized for the remote OS, refusing anything outside the
 * allowed roots.
 *
 * Done on THIS side so a write/mkdir/move that goes through `exec` (which has no
 * path jail of its own) cannot escape the workspace by `..` or an absolute path.
 */
export function resolveRemotePath(
  roots: readonly string[],
  raw: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const base = normalizeRemoteRoot(roots[0] ?? '/')
  const flavor = remoteFlavorOf(base)
  const value = String(raw ?? '').trim()
  if (!value || value === '.') return { ok: true, path: base }
  const resolved =
    flavor === 'windows' ? resolveWindowsPath(base, value) : resolvePosixPath(base, value)
  if (!resolved.ok) return resolved
  const inside = roots.some((root) => remotePathInside(root, resolved.path, flavor))
  if (!inside) return { ok: false, reason: `路径不在远端允许的根内：${raw}` }
  return resolved
}

function resolvePosixPath(
  base: string,
  value: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const absolute = value.startsWith('/')
  const joined = absolute ? value : `${base === '/' ? '' : base}/${value}`
  const parts: string[] = []
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return { ok: false, reason: `路径越出远端工作区：${value}` }
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return { ok: true, path: `/${parts.join('/')}` }
}

function resolveWindowsPath(
  base: string,
  value: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const fwd = toForwardSlashes(value)
  let drive = base.slice(0, 2).toUpperCase()
  let rest: string
  if (/^[A-Za-z]:\//.test(fwd)) {
    drive = fwd.slice(0, 2).toUpperCase()
    rest = fwd.slice(2)
  } else if (fwd.startsWith('/')) {
    // `/x` on Windows is the current drive's root, not the process root.
    rest = fwd
  } else {
    rest = `${base.slice(2)}/${fwd}`
  }
  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return { ok: false, reason: `路径越出远端工作区：${value}` }
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return { ok: true, path: parts.length ? `${drive}/${parts.join('/')}` : `${drive}/` }
}

/** Back-compat name: the old POSIX-only normalizer. */
export function normalizeRoot(root: string): string {
  return normalizeRemoteRoot(root)
}

/** Is this path itself one of the configured roots? */
export function isRemoteRoot(roots: readonly string[], path: string): boolean {
  return roots.some((root) => sameRemotePath(root, path, remoteFlavorOf(root)))
}

/** Is this a path on the remote at all (absolute POSIX or Windows drive)? */
export function isRemotePath(path: string): boolean {
  return isAbsoluteRemoteRoot(path)
}

/** POSIX single-quote, for the shell primitives built on `exec`. */
export function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}
