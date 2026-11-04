/**
 * Market search across GitHub and ClawHub.
 *
 * One source failing never fails the search: the UI still shows the others and
 * names the one that broke. Results are cached briefly because a keystroke-driven
 * search would otherwise spend GitHub's small anonymous quota in seconds.
 */
import { clawhubBase } from './refs.js'
import { githubJson } from './github.js'
import { fetchWithTimeout, MarketRateLimitError, USER_AGENT } from './http.js'
import type {
  SkillMarketHit,
  SkillMarketSearchRequest,
  SkillMarketSearchResult,
  SkillSource,
} from './types.js'

const CACHE_TTL_MS = 5 * 60_000
const CACHE_MAX = 200
const cache = new Map<string, { at: number; value: SkillMarketHit[] }>()

interface GithubRepoItem {
  full_name: string
  html_url: string
  description?: string | null
  stargazers_count?: number
  pushed_at?: string
}

interface GithubSearchBody {
  items?: GithubRepoItem[]
}

interface ClawhubItem {
  slug?: string
  ownerHandle?: string
  displayName?: string
  summary?: string
  canonicalUrl?: string
  install?: { reference?: string }
  stats?: { downloads?: number; stars?: number }
  native?: { skill?: { stats?: { downloads?: number; stars?: number } } }
}

export async function searchGithubRepos(q: string, limit: number): Promise<SkillMarketHit[]> {
  const query = encodeURIComponent(q)
  const body = await githubJson<GithubSearchBody>(
    `/search/repositories?q=${query}&sort=stars&order=desc&per_page=${limit}`,
  )
  return (body.items ?? []).map((item) => {
    const [owner, repo] = item.full_name.split('/')
    return {
      source: 'github' as const,
      installRef: item.full_name,
      name: repo ?? item.full_name,
      ...(item.description ? { description: item.description } : {}),
      ...(item.stargazers_count !== undefined ? { stars: item.stargazers_count } : {}),
      url: item.html_url,
      meta: {
        ...(owner ? { owner } : {}),
        ...(item.pushed_at ? { updatedAt: item.pushed_at } : {}),
      },
    }
  })
}

export async function searchClawhub(q: string, limit: number): Promise<SkillMarketHit[]> {
  const res = await fetchWithTimeout(
    `${clawhubBase()}/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}`,
    { headers: { accept: 'application/json', 'user-agent': USER_AGENT } },
    8_000,
  )
  if (!res.ok) throw new Error(`ClawHub 搜索失败：${res.status} ${res.statusText}`)
  const body = (await res.json()) as { results?: ClawhubItem[] }
  return (body.results ?? []).flatMap((item) => {
    const installRef = item.install?.reference
    const slug = item.slug
    if (!installRef || !slug) return []
    const stats = item.native?.skill?.stats ?? item.stats
    return [
      {
        source: 'clawhub' as const,
        installRef,
        name: item.displayName || slug,
        ...(item.summary ? { description: item.summary } : {}),
        ...(stats?.stars !== undefined ? { stars: stats.stars } : {}),
        url: item.canonicalUrl
          ? `${clawhubBase()}${item.canonicalUrl}`
          : `${clawhubBase()}/${installRef.split('/')[0]}/skills/${slug}`,
        meta: {
          ...(item.ownerHandle ? { owner: item.ownerHandle } : {}),
          ...(stats?.downloads !== undefined ? { downloads: stats.downloads } : {}),
        },
      },
    ]
  })
}

/** Search both markets (or the requested subset) and merge the answers. */
export async function searchSkillMarket(
  req: SkillMarketSearchRequest,
): Promise<SkillMarketSearchResult> {
  const q = req.q.trim()
  if (!q) throw new Error('q is required')
  const limit = Math.min(Math.max(1, Math.trunc(req.limit ?? 10)), 30)
  const sources: SkillSource[] = req.sources?.length ? req.sources : ['github', 'clawhub']

  const settled = await Promise.allSettled(
    sources.map(async (source) => ({
      source,
      hits:
        source === 'github'
          ? await cached(source, q, limit, () => searchGithubRepos(q, limit))
          : await cached(source, q, limit, () => searchClawhub(q, limit)),
    })),
  )

  const hits: SkillMarketHit[] = []
  const errors: Array<{ source: SkillSource; message: string }> = []
  let rateLimited = false
  for (const result of settled) {
    if (result.status === 'fulfilled') hits.push(...result.value.hits)
    else {
      const err = result.reason as unknown
      if (err instanceof MarketRateLimitError) rateLimited = true
      const source = sources[settled.indexOf(result)] ?? 'github'
      errors.push({ source, message: err instanceof Error ? err.message : String(err) })
    }
  }

  return {
    query: q,
    hits,
    ...(errors.length > 0 ? { errors } : {}),
    ...(rateLimited ? { rateLimited } : {}),
  }
}

async function cached(
  source: SkillSource,
  q: string,
  limit: number,
  load: () => Promise<SkillMarketHit[]>,
): Promise<SkillMarketHit[]> {
  const key = `${source}:${q.toLowerCase()}:${limit}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value
  const value = await load()
  cache.set(key, { at: Date.now(), value })
  if (cache.size > CACHE_MAX) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest) cache.delete(oldest[0])
  }
  return value
}

/** Tests rebuild the fixture world; the process keeps the cache otherwise. */
export function clearSkillMarketCache(): void {
  cache.clear()
}
