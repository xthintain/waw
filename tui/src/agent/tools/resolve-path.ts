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

/** `C:\…` / `C:/…` —— 盘符绝对路径。node:path 的 isAbsolute 只在 Windows 宿主上认它。 */
const WIN_DRIVE_ABS = /^[a-zA-Z]:[\\/]/
/** `\\server\share` —— UNC 路径（`\\?\` 长路径形式同样命中）。 */
const WIN_UNC_ABS = /^[\\/]{2}[^\\/]/

/** Resolve `target` inside `root`; reject any escape. Case-insensitive on Windows. */
export function resolvePathAgainstRoots(root: string, target: string): FencedPath | FencedPathErr {
  const base = resolve(root)
  // On non-Windows hosts a Windows drive/UNC string is not `isAbsolute`, so it
  // would be joined into the root and silently misinterpreted — reject it.
  // On Windows, `isAbsolute` + `relative` already handle drive mismatch and
  // UNC escapes, and pre-rejecting them would also reject a legitimate
  // absolute path that lives inside the root (the tool descriptions promise
  // that absolute paths inside the workspace are allowed).
  if (process.platform !== 'win32' && (WIN_DRIVE_ABS.test(target) || WIN_UNC_ABS.test(target))) {
    return { ok: false, reason: `path escapes workspace root: ${target}` }
  }
  // Normalize: `a/../b`, trailing separators and `.` segments must not make a
  // path look different to callers that compare it against the root (fs::remove
  // does exactly that). `resolve` also makes the containment check below sound.
  const abs = resolve(isAbsolute(target) ? target : join(base, target))
  const rel = relative(base, abs)
  // `rel` can be absolute (cross-drive on Windows) when `target` is on another drive;
  // such a result is always an escape, so reject it too.
  const escapes =
    rel !== '' &&
    (isAbsolute(rel) || rel.startsWith('..') || rel.split(sep).some((seg) => seg === '..'))
  if (escapes) return { ok: false, reason: `path escapes workspace root: ${abs}` }
  return { ok: true, path: abs }
}
