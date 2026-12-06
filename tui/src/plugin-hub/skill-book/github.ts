/**
 * GitHub skill books: preview from the API, install from a codeload ZIP.
 *
 * The ZIP (not the tarball) is deliberate: one archive reader then serves both
 * markets, and the package needs no `tar` dependency. codeload lays a ZIP out
 * exactly like a tarball — one top-level `<repo>-<ref>/` directory — which
 * `install.ts` strips before looking for SKILL.md.
 */
import { parseGithubRef } from './refs.js'
import {
  fetchWithTimeout,
  MarketRateLimitError,
  readBodyCapped,
  envMb,
  envMs,
  USER_AGENT,
} from './http.js'
import { parseSkillFrontmatterText } from './frontmatter.js'
import { resolveGithubTokenSync } from '../../github-discover/index.js'
import { SKILL_FILES_MAX, SKILL_MD_MAX_CHARS } from './types.js'
import type {
  GithubSkillCandidate,
  GithubSkillPreview,
  ParsedGithubSkillRef,
  SkillResolveResult,
} from './types.js'

const API_BASE = (): string =>
  (process.env.GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, '')
const CODELOAD = 'https://codeload.github.com'
const RAW = 'https://raw.githubusercontent.com'

interface RepoMeta {
  full_name: string
  description?: string | null
  default_branch?: string
  stargazers_count?: number
  language?: string | null
  license?: { spdx_id?: string | null } | null
}

interface TreeEntry {
  path: string
  type: 'blob' | 'tree' | string
}

interface Tree {
  tree: TreeEntry[]
  truncated?: boolean
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'user-agent': USER_AGENT,
  }
  const { token } = resolveGithubTokenSync()
  if (token) headers.authorization = `Bearer ${token}`
  return headers
}

export async function githubJson<T>(path: string, timeoutMs = 8_000): Promise<T> {
  const res = await fetchWithTimeout(
    `${API_BASE()}${path}`,
    { headers: githubHeaders() },
    timeoutMs,
  )
  if (res.status === 403 || res.status === 429) {
    throw new MarketRateLimitError('GitHub API 限速（未登录 60 次/小时；可设 GITHUB_TOKEN）')
  }
  if (!res.ok) throw new Error(`GitHub API 失败：${res.status} ${res.statusText}`)
  return (await res.json()) as T
}

/** Raw file text, or undefined when it does not exist / the request fails. */
async function rawText(
  owner: string,
  repo: string,
  ref: string,
  path: string,
  maxChars = SKILL_MD_MAX_CHARS,
): Promise<string | undefined> {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  try {
    const res = await fetchWithTimeout(
      `${RAW}/${owner}/${repo}/${ref}/${encoded}`,
      { headers: { 'user-agent': USER_AGENT } },
      6_000,
    )
    if (!res.ok) return undefined
    const text = await res.text()
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…（已截断）` : text
  } catch {
    return undefined
  }
}

/** Preview a repository (or a subdirectory of one) without installing it. */
export async function resolveGithubSkill(req: {
  ref: string
  version?: string
  subdir?: string
}): Promise<SkillResolveResult> {
  const parsed = parseGithubRef(req.ref, { version: req.version, subdir: req.subdir })
  const meta = await githubJson<RepoMeta>(`/repos/${parsed.owner}/${parsed.repo}`)
  const ref = parsed.ref || meta.default_branch || 'main'
  const tree = await githubJson<Tree>(
    `/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
  )
  const blobs = tree.tree.filter((e) => e.type === 'blob')

  const root = parsed.subdir ?? ''
  const book = await readBook(parsed, ref, blobs, root)
  const candidates = await collectCandidates(parsed, ref, blobs)

  const preview: GithubSkillPreview = {
    name: book.name ?? parsed.repo,
    ...(book.description ? { description: book.description } : {}),
    files: book.files,
    ...(book.skillMd ? { skillMd: book.skillMd } : {}),
    fullName: meta.full_name,
    defaultBranch: meta.default_branch || 'main',
    stars: meta.stargazers_count ?? 0,
    ...(meta.license?.spdx_id ? { license: meta.license.spdx_id } : {}),
    ...(meta.language ? { language: meta.language } : {}),
    ...(await readme(parsed, ref).then((readme) => (readme ? { readme } : {}))),
    skillCandidates: candidates,
    subdirs: collectSubdirs(tree.tree),
  }

  return {
    source: 'github',
    ref: parsed.installRef,
    installRef: parsed.installRef,
    ...(parsed.subdir ? { subdir: parsed.subdir } : {}),
    preview,
  }
}

interface BookInfo {
  name?: string
  description?: string
  files: string[]
  skillMd?: string
}

/** The book's own files (relative to its root), SKILL.md first. */
async function readBook(
  parsed: ParsedGithubSkillRef,
  ref: string,
  blobs: TreeEntry[],
  root: string,
): Promise<BookInfo> {
  const prefix = root ? `${root}/` : ''
  const files = blobs
    .filter((e) => e.path.startsWith(prefix))
    .map((e) => (prefix ? e.path.slice(prefix.length) : e.path))
    .filter((p) => p && !p.endsWith('/'))
  const order = (p: string): number => (/^skill\.md$/i.test(p) ? -1 : 0)
  files.sort((a, b) => order(a) - order(b) || a.localeCompare(b))

  const skillPath = blobs.find(
    (e) => e.path.toLowerCase() === `${prefix}skill.md`.toLowerCase(),
  )?.path
  const skillMd = skillPath ? await rawText(parsed.owner, parsed.repo, ref, skillPath) : undefined
  const meta = skillMd ? parseSkillFrontmatterText(skillMd) : null
  return {
    ...(meta?.name ? { name: meta.name } : {}),
    ...(meta?.description ? { description: meta.description } : {}),
    files: files.slice(0, SKILL_FILES_MAX),
    ...(skillMd ? { skillMd } : {}),
  }
}

/**
 * Up to 8 SKILL.md candidates, each with its own frontmatter.
 *
 * Fetched concurrently: a preview must not take one round trip per candidate
 * (a big multi-book repository was 22 s serially). Each request keeps its own
 * 6 s abort, so the whole call is still bounded.
 */
async function collectCandidates(
  parsed: ParsedGithubSkillRef,
  ref: string,
  blobs: TreeEntry[],
): Promise<GithubSkillCandidate[]> {
  const paths = blobs.filter((e) => /(^|\/)skill\.md$/i.test(e.path)).slice(0, 8)
  return Promise.all(
    paths.map(async (entry) => {
      const dir = entry.path.replace(/\/?skill\.md$/i, '')
      const text = await rawText(parsed.owner, parsed.repo, ref, entry.path)
      const meta = text ? parseSkillFrontmatterText(text) : null
      return {
        dir,
        skillMd: text ?? '',
        ...(meta?.name ? { name: meta.name } : {}),
        ...(meta?.description ? { description: meta.description } : {}),
      }
    }),
  )
}

/**
 * Repository directories up to depth 2.
 *
 * `hasSkills` means a SKILL.md exists somewhere below (a container directory
 * counts); `hasSkillMd` means this very directory is a book root. The UI must
 * preselect the latter — installing a container fails for lack of SKILL.md.
 */
function collectSubdirs(
  tree: TreeEntry[],
): Array<{ dir: string; hasSkills: boolean; hasSkillMd: boolean }> {
  const dirs = new Set<string>()
  for (const entry of tree) {
    if (entry.type !== 'tree') continue
    if (entry.path.split('/').length <= 2) dirs.add(entry.path)
  }
  return [...dirs]
    .map((dir) => ({
      dir,
      hasSkills: tree.some(
        (e) => e.type === 'blob' && e.path.startsWith(`${dir}/`) && /skill\.md$/i.test(e.path),
      ),
      hasSkillMd: tree.some(
        (e) => e.type === 'blob' && e.path.toLowerCase() === `${dir.toLowerCase()}/skill.md`,
      ),
    }))
    .sort((a, b) => Number(b.hasSkills) - Number(a.hasSkills) || a.dir.localeCompare(b.dir))
}

async function readme(parsed: ParsedGithubSkillRef, ref: string): Promise<string | undefined> {
  for (const name of ['README.md', 'readme.md', 'README.MD']) {
    const text = await rawText(parsed.owner, parsed.repo, ref, name)
    if (text) return text
  }
  return undefined
}

/** Download the repository as a ZIP at `ref` (codeload). */
export async function downloadGithubZip(parsed: ParsedGithubSkillRef): Promise<Buffer> {
  const ref = parsed.ref || 'HEAD'
  const encoded = ref.split('/').map(encodeURIComponent).join('/')
  const url = `${CODELOAD}/${parsed.owner}/${parsed.repo}/zip/${encoded}`
  const res = await fetchWithTimeout(
    url,
    { headers: { 'user-agent': USER_AGENT } },
    envMs('GITHUB_ZIP_TIMEOUT_MS', 120_000),
  )
  if (res.status === 404) throw new Error(`GitHub 上未找到仓库或分支：${parsed.installRef}`)
  if (!res.ok) throw new Error(`GitHub 下载失败：${res.status} ${res.statusText}`)
  return readBodyCapped(res, envMb('GITHUB_ZIP_MAX_MB', 100) * 1024 * 1024, 'GitHub 压缩包')
}
