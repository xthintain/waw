/**
 * GitHub multi-lane search execution engine with token auth, rate-limit
 * tracking, in-memory TTL caching, and graceful fallback.
 */
import { buildGithubHeaders, onGithubTokenChanged, resolveGithubToken } from './credentials.js'
import { rankDiscoverCandidates, type RawRepoCandidate } from './fuzzy-ranker.js'
import { planGithubSearch } from './query-planner.js'
import type {
  DiscoverKind,
  DiscoverSearchOptions,
  DiscoverSearchResult,
  ExecutedLaneSummary,
  GithubRateLimitBucket,
  PlannedLane,
} from './types.js'

const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX = 80
const SEARCH_TIMEOUT_MS = 9_000

interface CacheEntry {
  expiresAt: number
  result: DiscoverSearchResult
}

const searchCache = new Map<string, CacheEntry>()

export function clearDiscoverSearchCache(): void {
  searchCache.clear()
}

onGithubTokenChanged(() => {
  clearDiscoverSearchCache()
})

function apiBase(): string {
  return (process.env.GITHUB_API_BASE?.trim() || 'https://api.github.com').replace(/\/+$/, '')
}

interface GithubApiRepo {
  full_name?: string
  name?: string
  owner?: { login?: string }
  html_url?: string
  description?: string | null
  topics?: string[]
  stargazers_count?: number
  forks_count?: number
  language?: string | null
  license?: { spdx_id?: string | null } | null
  updated_at?: string
  pushed_at?: string
  default_branch?: string
  archived?: boolean
}

interface GithubApiRepoSearchResponse {
  items?: GithubApiRepo[]
}

interface GithubApiCodeItem {
  path?: string
  repository?: GithubApiRepo
}

interface GithubApiCodeSearchResponse {
  items?: GithubApiCodeItem[]
}

function parseRateHeaders(headers: Headers): GithubRateLimitBucket | undefined {
  const limit = Number(headers.get('x-ratelimit-limit'))
  const remaining = Number(headers.get('x-ratelimit-remaining'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (!Number.isFinite(limit) || !Number.isFinite(remaining)) return undefined
  return {
    limit,
    remaining,
    resetAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : '',
  }
}

function ensureCandidate(
  map: Map<string, RawRepoCandidate>,
  repo: GithubApiRepo,
): RawRepoCandidate | null {
  const fullName = repo.full_name?.trim()
  if (!fullName || !fullName.includes('/')) return null
  const key = fullName.toLowerCase()
  const existing = map.get(key)
  if (existing) {
    // Code search embeds a slim repository object without stars/topics; enrich if a fuller object arrives.
    if (typeof repo.stargazers_count === 'number' && repo.stargazers_count > existing.stars) {
      existing.stars = repo.stargazers_count
    }
    if (typeof repo.forks_count === 'number' && repo.forks_count > existing.forks) {
      existing.forks = repo.forks_count
    }
    if (Array.isArray(repo.topics) && repo.topics.length > existing.topics.length) {
      existing.topics = repo.topics
    }
    if (repo.description && !existing.description) existing.description = repo.description
    if (repo.language && !existing.language) existing.language = repo.language
    if (repo.license?.spdx_id && !existing.license) existing.license = repo.license.spdx_id
    if ((repo.pushed_at || repo.updated_at) && !existing.updatedAt) {
      existing.updatedAt = repo.pushed_at || repo.updated_at || ''
    }
    if (repo.default_branch && existing.defaultBranch === 'main') {
      existing.defaultBranch = repo.default_branch
    }
    return existing
  }
  const [ownerPart, repoPart] = fullName.split('/')
  const created: RawRepoCandidate = {
    fullName,
    owner: repo.owner?.login?.trim() || ownerPart || '',
    repo: repo.name?.trim() || repoPart || '',
    url: repo.html_url?.trim() || `https://github.com/${fullName}`,
    description: repo.description?.trim() || '',
    topics: Array.isArray(repo.topics) ? repo.topics : [],
    stars: typeof repo.stargazers_count === 'number' ? repo.stargazers_count : 0,
    forks: typeof repo.forks_count === 'number' ? repo.forks_count : 0,
    language: repo.language?.trim() || '',
    license:
      repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : '',
    updatedAt: repo.pushed_at || repo.updated_at || '',
    defaultBranch: repo.default_branch?.trim() || 'main',
    archived: Boolean(repo.archived),
    laneHits: [],
    codePaths: [],
  }
  map.set(key, created)
  return created
}

async function fetchGithubJson<T>(
  path: string,
  token: string,
  fetchImpl: typeof fetch,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<{
  ok: boolean
  status: number
  data?: T
  rateLimit?: GithubRateLimitBucket
  error?: string
}> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${apiBase()}${path}`, {
      headers: buildGithubHeaders(token),
      signal: controller.signal,
    })
    const rateLimit = parseRateHeaders(res.headers)
    if (res.status === 403 || res.status === 429) {
      return {
        ok: false,
        status: res.status,
        rateLimit,
        error: token
          ? `GitHub 搜索限速（HTTP ${res.status}）`
          : `GitHub 匿名搜索限速（HTTP ${res.status}，建议配置 GitHub Token 提升配额）`,
      }
    }
    if (!res.ok) {
      return { ok: false, status: res.status, rateLimit, error: `HTTP ${res.status}` }
    }
    const data = (await res.json()) as T
    return { ok: true, status: res.status, data, rateLimit }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function executeLane(
  lane: PlannedLane,
  token: string,
  candidates: Map<string, RawRepoCandidate>,
  fetchImpl: typeof fetch,
): Promise<{
  summary: ExecutedLaneSummary
  rateLimited: boolean
  rateLimit?: GithubRateLimitBucket
}> {
  const perPage = lane.perPage ?? 20
  if (lane.api === 'code') {
    const path = `/search/code?q=${encodeURIComponent(lane.q)}&per_page=${perPage}`
    const res = await fetchGithubJson<GithubApiCodeSearchResponse>(path, token, fetchImpl)
    if (!res.ok) {
      return {
        summary: {
          id: lane.id,
          api: lane.api,
          q: lane.q,
          label: lane.label,
          count: 0,
          error: res.error,
        },
        rateLimited: res.status === 403 || res.status === 429,
        rateLimit: res.rateLimit,
      }
    }
    const items = res.data?.items ?? []
    let rank = 0
    for (const item of items) {
      if (!item.repository) continue
      const cand = ensureCandidate(candidates, item.repository)
      if (!cand) continue
      if (item.path && !cand.codePaths.includes(item.path)) cand.codePaths.push(item.path)
      if (!cand.laneHits.some((h) => h.laneId === lane.id)) {
        cand.laneHits.push({
          laneId: lane.id,
          api: 'code',
          weight: lane.weight,
          rank,
          label: lane.label,
        })
        rank += 1
      }
    }
    return {
      summary: { id: lane.id, api: lane.api, q: lane.q, label: lane.label, count: items.length },
      rateLimited: false,
      rateLimit: res.rateLimit,
    }
  }

  const sortParam = lane.sort ? `&sort=${lane.sort}&order=desc` : ''
  const path = `/search/repositories?q=${encodeURIComponent(lane.q)}&per_page=${perPage}${sortParam}`
  const res = await fetchGithubJson<GithubApiRepoSearchResponse>(path, token, fetchImpl)
  if (!res.ok) {
    return {
      summary: {
        id: lane.id,
        api: lane.api,
        q: lane.q,
        label: lane.label,
        count: 0,
        error: res.error,
      },
      rateLimited: res.status === 403 || res.status === 429,
      rateLimit: res.rateLimit,
    }
  }
  const items = res.data?.items ?? []
  items.forEach((repo, idx) => {
    const cand = ensureCandidate(candidates, repo)
    if (!cand) return
    cand.laneHits.push({
      laneId: lane.id,
      api: 'repos',
      weight: lane.weight,
      rank: idx,
      label: lane.label,
    })
  })
  return {
    summary: { id: lane.id, api: lane.api, q: lane.q, label: lane.label, count: items.length },
    rateLimited: false,
    rateLimit: res.rateLimit,
  }
}

/**
 * Enrich code-search-only repositories (which lack stars/topics/updated_at in
 * `/search/code` payloads) with metadata from `/repos/{owner}/{repo}`.
 * Only called when authenticated (5,000 req/hr core quota), capped at 6 repos.
 */
async function enrichCodeOnlyRepos(
  candidates: Map<string, RawRepoCandidate>,
  token: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  if (!token) return
  const missingMeta = [...candidates.values()]
    .filter((c) => c.codePaths.length > 0 && c.stars === 0 && !c.updatedAt)
    .slice(0, 6)
  if (missingMeta.length === 0) return

  await Promise.all(
    missingMeta.map(async (cand) => {
      const res = await fetchGithubJson<GithubApiRepo>(
        `/repos/${encodeURIComponent(cand.owner)}/${encodeURIComponent(cand.repo)}`,
        token,
        fetchImpl,
        5_000,
      )
      if (res.ok && res.data) ensureCandidate(candidates, res.data)
    }),
  )
}

function cacheKey(opts: {
  query: string
  kind: DiscoverKind
  language: string
  limit: number
  includeCode: boolean
  authMode: 'token' | 'anonymous'
}): string {
  return JSON.stringify([
    opts.authMode,
    opts.kind,
    opts.language.toLowerCase(),
    opts.includeCode ? 1 : 0,
    opts.limit,
    opts.query.trim().toLowerCase(),
  ])
}

function putCache(key: string, result: DiscoverSearchResult): void {
  if (searchCache.size >= CACHE_MAX) {
    const oldest = searchCache.keys().next().value
    if (oldest !== undefined) searchCache.delete(oldest)
  }
  searchCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, result })
}

export async function searchGithubDiscover(
  options: DiscoverSearchOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoverSearchResult> {
  const started = Date.now()
  const query = options.query.trim()
  const kind: DiscoverKind = options.kind ?? 'all'
  const language = options.language?.trim() ?? ''
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? 12)), 30)

  const resolved = await resolveGithubToken(options.configDir)
  const token = resolved.token
  const authMode: 'token' | 'anonymous' = token ? 'token' : 'anonymous'
  const includeCode = options.includeCode ?? Boolean(token)

  const key = cacheKey({ query, kind, language, limit, includeCode, authMode })
  if (!options.bypassCache) {
    const hit = searchCache.get(key)
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.result, cached: true, elapsedMs: Date.now() - started }
    }
  }

  const plan = planGithubSearch({
    query,
    kind,
    language: language || undefined,
    hasToken: Boolean(token),
    includeCode,
  })

  const candidates = new Map<string, RawRepoCandidate>()
  const lanesRun: ExecutedLaneSummary[] = []
  const warnings: string[] = []
  let rateLimited = false
  let lastRateLimit: GithubRateLimitBucket | undefined

  if (plan.directRepo) {
    const [owner, repo] = plan.directRepo.split('/')
    const res = await fetchGithubJson<GithubApiRepo>(
      `/repos/${encodeURIComponent(owner!)}/${encodeURIComponent(repo!)}`,
      token,
      fetchImpl,
    )
    if (res.rateLimit) lastRateLimit = res.rateLimit
    if (res.ok && res.data) {
      const cand = ensureCandidate(candidates, res.data)
      if (cand) {
        cand.laneHits.push({
          laneId: 'direct-repo',
          api: 'repos',
          weight: 2.0,
          rank: 0,
          label: '精准仓库直达',
        })
      }
      lanesRun.push({
        id: 'direct-repo',
        api: 'repos',
        q: plan.directRepo,
        label: '精准仓库直达',
        count: 1,
      })
    } else {
      if (res.status === 403 || res.status === 429) rateLimited = true
      lanesRun.push({
        id: 'direct-repo',
        api: 'repos',
        q: plan.directRepo,
        label: '精准仓库直达',
        count: 0,
        error: res.error,
      })
      warnings.push(`未找到仓库 ${plan.directRepo}（${res.error ?? '未知错误'}）`)
    }
  } else {
    const laneResults = await Promise.all(
      plan.lanes.map((lane) => executeLane(lane, token, candidates, fetchImpl)),
    )
    for (const r of laneResults) {
      lanesRun.push(r.summary)
      if (r.rateLimited) rateLimited = true
      if (r.rateLimit) lastRateLimit = r.rateLimit
    }

    // Fallback fuzzy lane: if primary lanes yielded very few hits and we aren't rate-limited,
    // relax to the top single keyword so local fuzzy re-ranking still has candidates to work with.
    if (candidates.size < 3 && !rateLimited) {
      const relaxedTerm = plan.englishTerms[0] || plan.cjkTerms[0]
      if (relaxedTerm && relaxedTerm.toLowerCase() !== plan.normalized.toLowerCase()) {
        const suffix =
          plan.inferredKind === 'mcp'
            ? ' mcp'
            : plan.inferredKind === 'skill'
              ? ' skill'
              : plan.inferredKind === 'plugin'
                ? ' plugin'
                : ''
        const fallbackLane: PlannedLane = {
          id: 'fuzzy-fallback',
          api: 'repos',
          q: `${relaxedTerm}${suffix}`,
          weight: 0.85,
          label: '宽泛模糊兜底',
          perPage: 20,
        }
        const fb = await executeLane(fallbackLane, token, candidates, fetchImpl)
        lanesRun.push(fb.summary)
        if (fb.rateLimited) rateLimited = true
        if (fb.rateLimit) lastRateLimit = fb.rateLimit
      }
    }

    await enrichCodeOnlyRepos(candidates, token, fetchImpl)
  }

  if (!token && (kind === 'skill' || kind === 'mcp' || kind === 'plugin')) {
    warnings.push(
      '未配置 GitHub Token：已跳过代码级检索（如 SKILL.md / package.json），建议在设置中配置以获得更全更准的结果',
    )
  }
  if (rateLimited) {
    warnings.push(
      token
        ? '已触及 GitHub 搜索速率上限，稍后重试即可恢复'
        : '已触及 GitHub 匿名限速（10 次/分钟），配置 GitHub Token 可提升至 30 次/分钟 + 5,000 次/小时',
    )
  }

  const hits = rankDiscoverCandidates([...candidates.values()], plan, limit)

  const result: DiscoverSearchResult = {
    query,
    kind,
    authMode,
    elapsedMs: Date.now() - started,
    cached: false,
    corrections: plan.corrections,
    translations: plan.translations,
    lanesRun,
    rateLimited,
    ...(lastRateLimit ? { rateLimit: lastRateLimit } : {}),
    warnings,
    hits,
  }

  if (!rateLimited && hits.length > 0) putCache(key, result)
  return result
}
