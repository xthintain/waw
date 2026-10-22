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
  // Windows 形式（盘符 / UNC）在**任何宿主**上都按逃逸处理：工作区根内不可能
  // 合法容纳另一个盘符或网络共享。宿主自身的绝对路径仍允许，只要落在 root 内
  // （工具描述承诺「相对或绝对路径，须在工作区根内」）。
  if (WIN_DRIVE_ABS.test(target) || WIN_UNC_ABS.test(target)) {
    return { ok: false, reason: `path escapes workspace root: ${target}` }
  }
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
