// GitHub 全仓库搜索：Search 语法原样透传（topic:/language:/stars:/repo: 等）。
// 匿名 API 限速 10 req/min，结果进程内缓存 5 分钟；配 GITHUB_TOKEN 可提升配额。
import type { MarketSearchHit } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'
import { cached } from './search-cache'

const log = layerLogger('github-search', 'plugin', 'basic')

const DEFAULT_BASE = 'https://api.github.com'
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30
/** 已含 GitHub 限定符时不再追加默认条件 */
const QUALIFIER_RE = /\b(?:[a-z]+):/i

export interface GithubSearchOptions {
  sort?: 'relevance' | 'stars' | 'updated'
  limit?: number
  token?: string
  baseUrl?: string
}

export interface GithubSearchResult {
  hits: MarketSearchHit[]
  rateLimited?: boolean
}

interface GithubRepoItem {
  full_name?: string
  description?: string | null
  html_url?: string
  stargazers_count?: number
  pushed_at?: string
  language?: string | null
  topics?: string[]
  default_branch?: string
  license?: { spdx_id?: string | null } | null
}

interface GithubSearchResponse {
  items?: GithubRepoItem[]
}

export async function searchGithubRepos(
  q: string,
  opts: GithubSearchOptions = {},
): Promise<GithubSearchResult> {
  const query = q.trim()
  if (!query) return { hits: [] }
  const limit = clampLimit(opts.limit)
  const sort = opts.sort ?? 'relevance'

  return cached(`github:${query}:${sort}:${limit}`, async () => {
    const text = buildQuery(query)
    const params = new URLSearchParams({ q: text, per_page: String(limit) })
    if (sort !== 'relevance') {
      params.set('sort', sort === 'stars' ? 'stars' : 'updated')
      params.set('order', 'desc')
    }
    const base = opts.baseUrl ?? process.env.GITHUB_API_BASE ?? DEFAULT_BASE
    const res = await fetch(`${base}/search/repositories?${params.toString()}`, {
      headers: buildHeaders(opts.token),
      signal: AbortSignal.timeout(8_000),
    })
    if (res.status === 403 || res.status === 429) {
      log.warn(
        { q: query, status: res.status, event: 'github_search.rate_limited' },
        'rate limited',
      )
      return { hits: [], rateLimited: true }
    }
    if (!res.ok) throw new Error(`github search failed: ${res.status} ${res.statusText}`)
    const data = (await res.json()) as GithubSearchResponse
    const hits = (data.items ?? []).filter((item) => item.full_name).map((item) => toHit(item))
    log.debug({ q: query, count: hits.length, event: 'github_search.done' }, 'github search done')
    return { hits }
  })
}

function buildQuery(q: string): string {
  // 用户显式写限定符时完全尊重；否则收窄到名称/描述/README，避免命中无关仓库。
  return QUALIFIER_RE.test(q) ? q : `${q} in:name,description,readme`
}

function buildHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'waw-agent-plugin-hub',
  }
  const t = token ?? process.env.GITHUB_TOKEN
  if (t) headers.authorization = `Bearer ${t}`
  return headers
}

function toHit(item: GithubRepoItem): MarketSearchHit {
  const fullName = item.full_name ?? ''
  return {
    source: 'github',
    installRef: fullName,
    name: fullName,
    description: item.description ?? undefined,
    url: item.html_url ?? `https://github.com/${fullName}`,
    repoUrl: item.html_url ?? `https://github.com/${fullName}`,
    stars: item.stargazers_count,
    updatedAt: item.pushed_at,
    meta: compactMeta({
      language: item.language ?? undefined,
      license: item.license?.spdx_id ?? undefined,
      branch: item.default_branch,
      topics: item.topics?.slice(0, 6).join(', '),
    }),
  }
}

function compactMeta(input: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value) out[key] = value
  }
  return out
}

function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT)
}
