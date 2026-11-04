/**
 * Reference grammar for the three install channels.
 *
 * `plugin::install` has always taken an npm package name; GitHub and ClawHub add
 * two more shapes. Parsing lives here so the tool, the host routes and the UI all
 * agree on what a ref means, and so path safety (`subdir`) is checked once.
 */
import type { ParsedClawhubSkillRef, ParsedGithubSkillRef, SkillRefKind } from './types.js'

const NAME_RE = /^[A-Za-z0-9_.-]+$/
const GH_PREFIX = /^gh:/i
const GH_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)(.*)$/i
const GH_URL_SUFFIX_RE = /^\/(?:tree|blob)\/([^/?#]+)(?:\/(.*))?$/i

const CLAWHUB_PREFIX = /^clawhub:/i
const CLAWHUB_URL_RE = /^https?:\/\/(?:www\.)?clawhub\.ai\/([^/?#]+)\/skills\/([^/?#]+)/i
const CLAWHUB_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

/** Parse `owner/repo`, `owner/repo@ref`, `owner/repo/subdir[@ref]`, `gh:`, GitHub URLs. */
export function parseGithubRef(
  raw: string,
  overrides: { version?: string; subdir?: string } = {},
): ParsedGithubSkillRef {
  const input = raw.trim().replace(GH_PREFIX, '')
  if (!input) throw new Error('GitHub ref is required')

  let owner: string
  let repo: string
  let parsedRef: string | undefined
  let parsedSubdir: string | undefined

  const url = GH_URL_RE.exec(input)
  if (url) {
    owner = url[1]!
    repo = stripGitSuffix(url[2]!)
    const rest = url[3] ?? ''
    const suffix = GH_URL_SUFFIX_RE.exec(rest.replace(/[?#].*$/, ''))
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

  // Explicit overrides win over anything the ref itself carried.
  const ref = overrides.version?.trim() || parsedRef
  const subdir = normalizeSubdir(overrides.subdir) ?? parsedSubdir

  if (!NAME_RE.test(owner) || !NAME_RE.test(repo)) {
    throw new Error(`invalid GitHub owner/repo: ${owner}/${repo}`)
  }

  // Subdir first, ref last: a ref may contain `/` (feature/x), so it has to be
  // the tail to be readable back.
  const installRef = `${owner}/${repo}${subdir ? `/${subdir}` : ''}${ref ? `@${ref}` : ''}`
  return { owner, repo, ref, subdir, installRef }
}

function stripGitSuffix(repo: string): string {
  return repo.replace(/\.git$/i, '')
}

/** Reject absolute paths, `..`, backslashes and empty segments. */
export function normalizeSubdir(subdir?: string): string | undefined {
  const raw = subdir?.trim().replace(/^\/+|\/+$/g, '')
  if (!raw) return undefined
  const parts = raw.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error(`invalid subdir: ${subdir}`)
  }
  return parts.join('/')
}

/** Parse `owner/slug`, `clawhub:owner/slug` and `https://clawhub.ai/<owner>/skills/<slug>`. */
export function parseClawhubRef(raw: string, version?: string): ParsedClawhubSkillRef {
  const input = raw.trim()
  if (!input) throw new Error('ClawHub ref is required')

  let owner: string
  let slug: string
  const url = CLAWHUB_URL_RE.exec(input)
  if (url) {
    owner = decodeURIComponent(url[1]!)
    slug = decodeURIComponent(url[2]!)
  } else {
    const parts = input.replace(CLAWHUB_PREFIX, '').split('/').filter(Boolean)
    if (parts.length !== 2) {
      throw new Error(`ClawHub 引用格式应为 owner/slug 或 clawhub:owner/slug：${raw}`)
    }
    owner = parts[0]!
    slug = parts[1]!
  }
  if (!CLAWHUB_NAME_RE.test(owner) || !CLAWHUB_NAME_RE.test(slug)) {
    throw new Error(`无效的 ClawHub 引用：${raw}`)
  }

  const installRef = `${owner}/${slug}`
  return {
    owner,
    slug,
    version: version?.trim() || undefined,
    installRef,
    pageUrl: `${clawhubBase()}/${encodeURIComponent(owner)}/skills/${encodeURIComponent(slug)}`,
  }
}

/** Base URL of the ClawHub API; `CLAWHUB_URL` lets tests and mirrors point elsewhere. */
export function clawhubBase(): string {
  return (process.env.CLAWHUB_URL?.trim() || 'https://clawhub.ai').replace(/\/+$/, '')
}

/**
 * Decide which channel a ref belongs to.
 *
 * A bare name or `@scope/pkg` is npm; a two-segment `owner/repo` can only be
 * GitHub (npm names never contain `/`).
 */
export function classifySkillRef(raw: string): SkillRefKind {
  const t = raw.trim()
  if (CLAWHUB_PREFIX.test(t) || /^https?:\/\/(?:www\.)?clawhub\.ai\//i.test(t)) return 'clawhub'
  if (GH_PREFIX.test(t) || /^https?:\/\/(?:www\.)?github\.com\//i.test(t)) return 'github'
  if (t.startsWith('@')) return 'npm'
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(t)) return 'github'
  return 'npm'
}
