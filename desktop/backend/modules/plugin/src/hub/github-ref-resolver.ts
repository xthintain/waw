// GitHub ref 解析：owner/repo、owner/repo@ref、owner/repo/subdir、完整 URL、gh: 前缀。
// 只做语法解析与路径安全校验；网络元数据在 github-install / github-preview 里取。
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('github-ref-resolver', 'plugin', 'basic')

const NAME_RE = /^[A-Za-z0-9_.-]+$/
const GH_PREFIX = /^gh:/i
const FULL_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)(.*)$/i
const URL_SUFFIX_RE = /^\/(?:tree|blob)\/([^/?#]+)(?:\/(.*))?$/i

export interface ParsedGithubRef {
  owner: string
  repo: string
  /** branch / tag / SHA；空表示默认分支 */
  ref?: string
  /** 书根相对仓库的子目录；空表示仓库根 */
  subdir?: string
  /** 规范化安装引用：owner/repo[/subdir][@ref] */
  installRef: string
}

/** 解析失败抛错（调用方转成 400）。 */
export function parseGithubRef(raw: string, overrides: { version?: string; subdir?: string } = {}) {
  const input = raw.trim().replace(GH_PREFIX, '')
  if (!input) throw new Error('GitHub ref is required')

  let owner: string
  let repo: string
  let parsedRef: string | undefined
  let parsedSubdir: string | undefined

  const url = FULL_URL_RE.exec(input)
  if (url) {
    owner = url[1]!
    repo = stripGitSuffix(url[2]!)
    const rest = url[3] ?? ''
    const suffix = URL_SUFFIX_RE.exec(rest.replace(/[?#].*$/, ''))
    if (suffix) {
      parsedRef = decodeURIComponent(suffix[1]!)
      parsedSubdir = normalizeSubdir(suffix[2] ? decodeURIComponent(suffix[2]) : '')
    }
  } else {
    const at = input.indexOf('@')
    const base = at >= 0 ? input.slice(0, at) : input
    if (at >= 0) parsedRef = input.slice(at + 1).trim() || undefined
    const parts = base.split('/').filter(Boolean)
    if (parts.length < 2) throw new Error(`invalid GitHub ref (expected owner/repo): ${raw}`)
    owner = parts[0]!
    repo = stripGitSuffix(parts[1]!)
    if (parts.length > 2) parsedSubdir = normalizeSubdir(parts.slice(2).join('/'))
  }

  // 显式覆盖优先于 ref 内解析出的值。
  const ref = overrides.version?.trim() || parsedRef
  const subdir = normalizeSubdir(overrides.subdir) ?? parsedSubdir

  if (!NAME_RE.test(owner) || !NAME_RE.test(repo)) {
    throw new Error(`invalid GitHub owner/repo: ${owner}/${repo}`)
  }

  // 子目录在前、ref 在后：ref 可能含 `/`（如 feature/x），放末尾才能整体回读。
  const installRef = `${owner}/${repo}${subdir ? `/${subdir}` : ''}${ref ? `@${ref}` : ''}`
  const parsed: ParsedGithubRef = { owner, repo, ref, subdir, installRef }
  log.debug({ installRef, event: 'github_ref.parsed' }, 'github ref parsed')
  return parsed
}

function stripGitSuffix(repo: string): string {
  return repo.replace(/\.git$/i, '')
}

/** 子目录安全校验：拒绝绝对路径、`..`、反斜杠与空段。 */
export function normalizeSubdir(subdir?: string): string | undefined {
  const raw = subdir?.trim().replace(/^\/+|\/+$/g, '')
  if (!raw) return undefined
  const parts = raw.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error(`invalid subdir: ${subdir}`)
  }
  return parts.join('/')
}
