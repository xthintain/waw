// agent/tools/resolve-path.ts — path fence helper (Windows-safe relative check).
import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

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
/** Win32 保留设备名（含扩展名形式，如 `CON.txt` / `NUL.log`）。 */
const WIN_RESERVED_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/
/** 是否含控制字符（含 NUL）。 */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * A path segment that is safe on POSIX but aliases to something else under
 * Win32 normalization: trailing dots/spaces are stripped by Win32 (`.. ` → `..`,
 * `foo.` → `foo`), reserved device names address devices, and `:` selects an
 * alternate data stream.
 */
function unsafeSegmentReason(segment: string): string | null {
  if (!segment || segment === '.' || segment === '..') return null
  if (hasControlChars(segment)) return 'control character'
  if (segment.includes(':')) return 'colon'
  if (/[ .]$/.test(segment)) return 'trailing dot or space'
  const stem = segment.split('.')[0]!.replace(/ +$/, '').toUpperCase()
  if (WIN_RESERVED_DEVICE.test(stem)) return 'reserved device name'
  return null
}

/**
 * Validate the lexical spelling of `target` before any normalization can hide
 * a Win32 alias. The optional leading drive prefix (`C:\`) is syntax, not a
 * segment; a drive-relative spelling (`C:foo`) is rejected.
 */
function validateTargetSegments(target: string): string | null {
  let body = target
  const drive = /^[a-zA-Z]:/.exec(body)
  if (drive) {
    const next = body[2]
    if (next === '/' || next === '\\') {
      body = body.slice(drive[0].length)
    } else {
      return 'drive-relative path'
    }
  }
  for (const segment of body.split(/[\\/]/)) {
    const reason = unsafeSegmentReason(segment)
    if (reason) return reason
  }
  return null
}

/**
 * Resolve `absPath` through symlinks, tolerating a suffix that does not exist
 * yet (a new file/directory): the nearest existing ancestor is canonicalized
 * and the missing suffix is appended verbatim. Returns null when the path cannot
 * be resolved safely (e.g. a dangling symlink or a symlink loop) so the caller
 * fails closed.
 */
function canonicalizeBestEffort(absPath: string): string | null {
  const missing: string[] = []
  let current = absPath
  for (;;) {
    try {
      const real = realpathSync(current)
      return missing.length > 0 ? join(real, ...missing.reverse()) : real
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return null
      // A dangling symlink makes realpath fail with ENOENT while lstat sees the
      // link itself; walking up would lose the link target, so fail closed.
      let dangling = false
      try {
        lstatSync(current)
        dangling = true
      } catch {
        /* truly absent component */
      }
      if (dangling) return null
      const parent = dirname(current)
      if (parent === current) return null
      missing.push(basename(current))
      current = parent
    }
  }
}

function isOutsideRelative(rel: string): boolean {
  if (rel === '') return false
  if (isAbsolute(rel)) return true
  return rel.split(/[\\/]/).some((part) => part === '..')
}

/** Resolve `target` inside `root`; reject any escape or symlink escape. Case-insensitive on Windows. */
export function resolvePathAgainstRoots(root: string, target: string): FencedPath | FencedPathErr {
  const rawTarget = String(target ?? '')
  if (rawTarget.includes('\0')) {
    return { ok: false, reason: `path escapes workspace root: ${rawTarget}` }
  }
  const base = resolve(root)
  // On non-Windows hosts a Windows drive/UNC string is not `isAbsolute`, so it
  // would be joined into the root and silently misinterpreted — reject it.
  // On Windows, `isAbsolute` + `relative` already handle drive mismatch and
  // UNC escapes, and pre-rejecting them would also reject a legitimate
  // absolute path that lives inside the root (the tool descriptions promise
  // that absolute paths inside the workspace are allowed).
  if (
    process.platform !== 'win32' &&
    (WIN_DRIVE_ABS.test(rawTarget) || WIN_UNC_ABS.test(rawTarget))
  ) {
    return { ok: false, reason: `path escapes workspace root: ${rawTarget}` }
  }
  const badSegment = validateTargetSegments(rawTarget)
  if (badSegment) {
    return { ok: false, reason: `path escapes workspace root: ${rawTarget} (${badSegment})` }
  }
  // Normalize: `a/../b`, trailing separators and `.` segments must not make a
  // path look different to callers that compare it against the root (fs::remove
  // does exactly that). `resolve` also makes the containment check below sound.
  const abs = resolve(isAbsolute(rawTarget) ? rawTarget : join(base, rawTarget))
  const rel = relative(base, abs)
  // `rel` can be absolute (cross-drive on Windows) when `target` is on another drive;
  // such a result is always an escape, so reject it too.
  if (isOutsideRelative(rel)) return { ok: false, reason: `path escapes workspace root: ${abs}` }

  // Follow symlinks/junctions on both sides: a link inside the workspace must
  // not let a read/write/remove land outside it. Nonexistent paths are checked
  // at their nearest existing ancestor so a new file cannot be created through
  // a symlinked directory that points outside.
  const canonicalBase = canonicalizeBestEffort(base)
  const canonicalAbs = canonicalizeBestEffort(abs)
  if (!canonicalBase || !canonicalAbs) {
    return { ok: false, reason: `path escapes workspace root: ${abs}` }
  }
  if (isOutsideRelative(relative(canonicalBase, canonicalAbs))) {
    return { ok: false, reason: `path escapes workspace root: ${abs}` }
  }
  return { ok: true, path: abs }
}
