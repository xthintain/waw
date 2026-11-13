// 市场聚合搜索：npm / GitHub / 官方 MCP Registry / ClawHub 并行，单源失败不拖垮整体。
import type {
  MarketSearchHit,
  MarketSearchRequest,
  MarketSearchResult,
  MarketSource,
} from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'
import { searchNpmPackages } from './npm-search'
import { searchGithubRepos } from './github-search'
import { searchMcpRegistry } from './mcp-registry-search'
import { searchClawhub } from './clawhub-search'

const log = layerLogger('market-search', 'plugin', 'basic')

const ALL_SOURCES: MarketSource[] = ['npm', 'github', 'mcp-registry', 'clawhub']
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30

export async function searchMarket(body: MarketSearchRequest): Promise<MarketSearchResult> {
  const query = String(body.q ?? '').trim()
  if (!query) throw new Error('q is required')
  const limit = clampLimit(body.limit)
  const sources = normalizeSources(body.sources)
  const sort = body.sort ?? 'relevance'

  const settled = await Promise.allSettled(
    sources.map(async (source) => ({
      source,
      result: await searchSource(source, query, limit, sort),
    })),
  )

  const hits: MarketSearchHit[] = []
  const errors: MarketSearchResult['errors'] = []
  let rateLimited = false

  for (let i = 0; i < settled.length; i += 1) {
    const source = sources[i]!
    const result = settled[i]!
    if (result.status === 'rejected') {
      const message = result.reason instanceof Error ? result.reason.message : String(result.reason)
      errors.push({ source, message })
      log.warn({ source, err: message, event: 'market_search.source_failed' }, 'source failed')
      continue
    }
    if (result.value.result.rateLimited) rateLimited = true
    hits.push(...result.value.result.hits)
  }

  const deduped = dedupe(hits)
  const sorted = sortHits(deduped, sort)
  log.debug(
    { q: query, sources, count: sorted.length, event: 'market_search.done' },
    'market search done',
  )
  return {
    query,
    hits: sorted,
    ...(errors.length > 0 ? { errors } : {}),
    ...(rateLimited ? { rateLimited } : {}),
  }
}

async function searchSource(
  source: MarketSource,
  q: string,
  limit: number,
  sort: MarketSearchRequest['sort'],
): Promise<{ hits: MarketSearchHit[]; rateLimited?: boolean }> {
  switch (source) {
    case 'npm':
      return { hits: await searchNpmAsMarket(q, limit) }
    case 'github':
      return searchGithubRepos(q, { limit, sort: sort === 'relevance' ? 'relevance' : sort })
    case 'mcp-registry':
      return { hits: await searchMcpRegistry(q, { limit }) }
    case 'clawhub':
      return { hits: await searchClawhub(q, { limit }) }
  }
}

async function searchNpmAsMarket(q: string, limit: number): Promise<MarketSearchHit[]> {
  const hits = await searchNpmPackages(q, limit)
  return hits.map((hit) => ({
    source: 'npm' as const,
    installRef: hit.name,
    name: hit.name,
    description: hit.description,
    version: hit.version,
    url: `https://www.npmjs.com/package/${hit.name}`,
    meta: {
      score: Math.round((hit.score ?? 0) * 100) / 100,
      ...(hit.keywords?.length ? { keywords: hit.keywords.slice(0, 6).join(', ') } : {}),
    },
  }))
}

function normalizeSources(input?: MarketSource[]): MarketSource[] {
  if (!input || input.length === 0) return ALL_SOURCES
  const seen = new Set<MarketSource>()
  for (const source of input) {
    if (ALL_SOURCES.includes(source)) seen.add(source)
  }
  return seen.size > 0 ? [...seen] : ALL_SOURCES
}

function dedupe(hits: MarketSearchHit[]): MarketSearchHit[] {
  const seen = new Set<string>()
  const out: MarketSearchHit[] = []
  for (const hit of hits) {
    const key = `${hit.source}:${hit.installRef}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(hit)
  }
  return out
}

function sortHits(hits: MarketSearchHit[], sort: MarketSearchRequest['sort']): MarketSearchHit[] {
  if (sort === 'stars') {
    return [...hits].sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1))
  }
  if (sort === 'updated') {
    return [...hits].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
  }
  // relevance：保留各源自身的排序
  return hits
}

function clampLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT
  return Math.min(Math.max(1, Math.floor(limit)), MAX_LIMIT)
}
