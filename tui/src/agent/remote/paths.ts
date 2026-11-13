/**
 * Remote path rules, shared by the router and its adapters.
 *
 * Kept apart from `routing.ts` so the adapter table can import them without the
 * router importing the adapters it dispatches to.
 */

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
 * default root, normalized POSIX, refusing anything outside the allowed roots.
 *
 * Done on THIS side so a write/mkdir/move that goes through `exec` (which has no
 * path jail of its own) cannot escape the workspace by `..` or an absolute path.
 */
export function resolveRemotePath(
  roots: readonly string[],
  raw: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  const base = normalizeRoot(roots[0] ?? '/')
  const value = String(raw ?? '').trim()
  if (!value || value === '.') return { ok: true, path: base }
  const absolute = value.startsWith('/')
  const joined = absolute ? value : `${base === '/' ? '' : base}/${value}`
  const parts: string[] = []
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return { ok: false, reason: `路径越出远端工作区：${raw}` }
      parts.pop()
      continue
    }
    parts.push(part)
  }
  const path = `/${parts.join('/')}`
  const inside = roots.some((root) => {
    const r = normalizeRoot(root)
    return path === r || r === '/' || path.startsWith(`${r}/`)
  })
  if (!inside) return { ok: false, reason: `路径不在远端允许的根内：${raw}` }
  return { ok: true, path }
}

export function normalizeRoot(root: string): string {
  const trimmed = String(root ?? '').replace(/\/+$/, '')
  return trimmed || '/'
}

/** Is this path itself one of the configured roots? */
export function isRemoteRoot(roots: readonly string[], path: string): boolean {
  return roots.some((root) => {
    const r = normalizeRoot(root)
    return r === '/' || path === r
  })
}

/** POSIX single-quote, for the shell primitives built on `exec`. */
export function shQuote(value: string): string {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}
