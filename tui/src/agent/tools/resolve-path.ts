// agent/tools/resolve-path.ts — path fence helper (Windows-safe relative check).
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface FencedPath {
  ok: true
  path: string
}
export interface FencedPathErr {
  ok: false
  reason: string
}

/** Resolve `target` inside `root`; reject any escape. Case-insensitive on Windows. */
export function resolvePathAgainstRoots(root: string, target: string): FencedPath | FencedPathErr {
  const base = resolve(root)
  const abs = isAbsolute(target) ? target : join(base, target)
  const rel = relative(base, abs)
  // `rel` can be absolute (cross-drive on Windows) when `target` is on another drive;
  // such a result is always an escape, so reject it too.
  const escapes =
    rel !== '' &&
    (isAbsolute(rel) || rel.startsWith('..') || rel.split(sep).some((seg) => seg === '..'))
  if (escapes) return { ok: false, reason: `path escapes workspace root: ${abs}` }
  return { ok: true, path: abs }
}
