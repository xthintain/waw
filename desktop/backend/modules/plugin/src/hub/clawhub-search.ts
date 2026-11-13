// ClawHub skill 市场搜索（clawhub.ai，免鉴权只读；sk 安装走 /api/v1/download 的 ZIP）。
import type { MarketSearchHit } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'
import { cached } from './search-cache'

const log = layerLogger('clawhub-search', 'plugin', 'basic')

const DEFAULT_BASE = 'https://clawhub.ai'
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30

interface ClawhubSearchItem {
  slug?: string
  displayName?: string
  summary?: string
  version?: string
  ownerHandle?: string
  canonicalUrl?: string
  score?: number
  stats?: { downloads?: number; stars?: number }
}

interface ClawhubSearchResponse {
  results?: ClawhubSearchItem[]
}

export interface ClawhubSearchOptions {
  limit?: number
  baseUrl?: string
}

export async function searchClawhub(
  q: string,
  opts: ClawhubSearchOptions = {},
): Promise<MarketSearchHit[]> {
  const query = q.trim()
  if (!query) return []
  const limit = clampLimit(opts.limit)

  return cached(`clawhub:${query}:${limit}`, async () => {
    const base = opts.baseUrl ?? process.env.CLAWHUB_URL ?? DEFAULT_BASE
    const params = new URLSearchParams({ q: query, limit: String(limit) })
    const res = await fetch(`${base}/api/v1/search?${params.toString()}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) throw new Error(`clawhub search failed: ${res.status} ${res.statusText}`)
    const data = (await res.json()) as ClawhubSearchResponse
    const hits = (data.results ?? [])
      .map((item) => toHit(item, base))
      .filter((hit): hit is MarketSearchHit => hit !== null)
    log.debug({ q: query, count: hits.length, event: 'clawhub_search.done' }, 'clawhub done')
    return hits
  })
}

function toHit(item: ClawhubSearchItem, base: string): MarketSearchHit | null {
  const slug = item.slug?.trim()
  const owner = item.ownerHandle?.trim()
  if (!slug || !owner) return null
  const pageUrl = item.canonicalUrl
    ? new URL(item.canonicalUrl, base).toString()
    : `${base}/${owner}/skills/${slug}`
  return {
    source: 'clawhub',
    installRef: `${owner}/${slug}`,
    name: item.displayName?.trim() || slug,
    description: item.summary,
    version: item.version,
    kind: 'skill',
    url: pageUrl,
    stars: item.stats?.stars,
    meta: {
      ...(item.stats?.downloads !== undefined ? { downloads: item.stats.downloads } : {}),
      owner,
    },
  }
}

function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT)
}
