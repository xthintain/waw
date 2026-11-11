/**
 * The path the 工程树 project dialog accepts.
 *
 * Two shapes, matching the rest of the sidebar:
 *   - a relative name (`eng/demo`) or `~/projects/eng/demo` — a project the
 *     host creates under `~/projects`;
 *   - an existing absolute directory — a repository that already has files
 *     and Git history, which `tree.init` imports.
 *
 * The host is the authority (it expands, creates, canonicalises and refuses
 * home/repo/root); this parser only rejects obvious typos before a long init
 * and derives the project name. `location` keeps what the user typed in the
 * relative/`~` case, so the project row survives a moved home directory.
 */
export type ParsedTreeLocation =
  { ok: true; location: string; name: string } | { ok: false; error: string }

const RELATIVE_SEGMENT = /^[^/\\]+$/

export function parseTreeProjectLocation(input: string): ParsedTreeLocation {
  const raw = input.trim().replace(/\/+$/, '')
  if (!raw) return { ok: false, error: '写一个项目路径' }
  if (raw.startsWith('ssh://')) return { ok: false, error: '工程树只支持本机目录' }
  if (/^[A-Za-z]:/.test(raw)) return { ok: false, error: '写本机路径，不要写盘符路径' }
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

  if (raw.startsWith('/')) {
    const name = raw.split('/').filter(Boolean).at(-1) ?? 'project'
    return { ok: true, location: raw, name }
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
