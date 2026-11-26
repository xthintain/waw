/**
 * The path the 工程树 project dialog accepts.
 *
 * Two shapes, matching the rest of the sidebar:
 *   - a relative name (`eng/demo`) or `~/projects/eng/demo` — a project the
 *     host creates under `<home>/projects`;
 *   - an existing absolute directory — a repository that already has files
 *     and Git history, which `tree.init` imports. `/home/me/repo` everywhere,
 *     plus `C:\repos\demo` / `\\server\share\repo` when the shell runs on
 *     Windows (`isAbsoluteFsPath`, so the dialog and the folder browser agree).
 *
 * The host is the authority (it expands, creates, canonicalises and refuses
 * home/repo/root); this parser only rejects obvious typos before a long init
 * and derives the project name. `location` keeps what the user typed in the
 * relative/`~` case, so the project row survives a moved home directory, and
 * keeps the user's own spelling of an absolute path.
 */
import { fsPathName, isAbsoluteFsPath, parentFsPath, trimTrailingSep } from './fs-path'

export type ParsedTreeLocation =
  { ok: true; location: string; name: string } | { ok: false; error: string }

export interface TreeLocationOptions {
  /**
   * True when the dialog runs on Windows. Off by default: a drive path typed
   * into the Linux build is a name with a colon in it, and accepting it would
   * make `<home>/projects/C:\repos\demo` — so the old rejections stay there.
   */
  windows?: boolean
}

const RELATIVE_SEGMENT = /^[^/\\]+$/
const DRIVE_PREFIX = /^[A-Za-z]:/

export function parseTreeProjectLocation(
  input: string,
  options: TreeLocationOptions = {},
): ParsedTreeLocation {
  const typed = input.trim()
  if (!typed) return { ok: false, error: '写一个项目路径' }
  if (typed.startsWith('ssh://')) return { ok: false, error: '工程树只支持本机目录' }

  // Keep roots intact (`C:\` stays `C:\`), drop trailing separators elsewhere.
  // A bare `C:` (the current directory on that drive) normalises to `C:/` here,
  // so it is judged as a root instead of slipping through as a project name.
  const raw = trimTrailingSep(typed)
  if (!options.windows) {
    if (DRIVE_PREFIX.test(raw)) return { ok: false, error: '写本机路径，不要写盘符路径' }
    if (raw.includes('\\')) return { ok: false, error: '路径里不能用反斜杠' }
  }
  if (isAbsoluteFsPath(raw)) {
    if (parentFsPath(raw) === null) {
      return { ok: false, error: '不能用磁盘根目录做工程树，请写具体项目目录' }
    }
    return { ok: true, location: raw, name: fsPathName(raw) }
  }
  // On Windows `C:repos` is drive-relative — the current directory on C: — not
  // an absolute path and not a project name; it must not become a directory
  // called `C:repos` (colons are not legal in Windows file names anyway).
  if (DRIVE_PREFIX.test(raw)) return { ok: false, error: '写完整路径，例如 C:\\repos\\demo' }
  if (raw.includes('\\')) return { ok: false, error: '路径里不能用反斜杠' }
  if (raw === '~') return { ok: false, error: '不能用主目录做工程树，请写具体项目目录' }

  if (raw.startsWith('~/')) {
    const rest = raw.slice(2)
    if (rest === 'projects') {
      return { ok: false, error: '不能用 ~/projects 本身，请写它下面的具体项目' }
    }
    if (!rest.startsWith('projects/')) {
      return { ok: false, error: '~/ 下只支持 ~/projects/<项目>' }
    }
    const rel = rest.slice('projects/'.length)
    return relative(rel, raw)
  }

  return relative(raw, `~/projects/${raw}`)
}

function relative(rel: string, location: string): ParsedTreeLocation {
  const segments = rel.split('/')
  if (
    segments.some((part) => !RELATIVE_SEGMENT.test(part) || part === '.' || part === '..' || !part)
  ) {
    return { ok: false, error: '路径里不能有空段、.. 或反斜杠' }
  }
  return { ok: true, location, name: segments[segments.length - 1]! }
}
