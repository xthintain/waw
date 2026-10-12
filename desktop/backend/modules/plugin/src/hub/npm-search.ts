// npm registry 模糊搜索：查找相似插件包。
import type { SearchPluginRefHit } from '@desktop/shared-types'
import { layerLogger } from '@desktop/shared/logger'

const log = layerLogger('npm-search', 'plugin', 'basic')

interface NpmSearchResponse {
  objects?: Array<{
    package?: {
      name?: string
      version?: string
      description?: string
      keywords?: string[]
    }
    score?: {
      final?: number
    }
    searchScore?: number
  }>
}

const DEFAULT_LIMIT = 8
const MAX_LIMIT = 20

export async function searchNpmPackages(
  q: string,
  limit = DEFAULT_LIMIT,
): Promise<SearchPluginRefHit[]> {
  const query = q.trim()
  if (!query) return []
  const size = Math.min(Math.max(1, Math.floor(limit) || DEFAULT_LIMIT), MAX_LIMIT)

  // 主查询 + 带 mcp 偏置的补充查询，合并去重后按分数排序
  const primary = await fetchNpmSearch(query, size)
  const boosted =
    /\bmcp\b/i.test(query) || query.toLowerCase().includes('mcp')
      ? []
      : await fetchNpmSearch(`${query} mcp`, size)

  const byName = new Map<string, SearchPluginRefHit>()
  for (const hit of [...primary, ...boosted]) {
    const prev = byName.get(hit.name)
    if (!prev || hit.score > prev.score) byName.set(hit.name, hit)
  }

  const out = [...byName.values()]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, size)
  log.debug({ query, count: out.length, event: 'npm_search.done' }, 'npm search done')
  return out
}

async function fetchNpmSearch(text: string, size: number): Promise<SearchPluginRefHit[]> {
  const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(text)}&size=${size}`
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  })
  if (!res.ok) {
    throw new Error(`npm search failed: ${res.status} ${res.statusText}`)
  }
  const json = (await res.json()) as NpmSearchResponse
  const hits: SearchPluginRefHit[] = []
  for (const obj of json.objects ?? []) {
    const name = obj.package?.name?.trim()
    if (!name) continue
    const version = obj.package?.version?.trim() || 'latest'
    const description = obj.package?.description?.trim() || undefined
    const keywords = obj.package?.keywords?.filter(Boolean)
    const score = typeof obj.score?.final === 'number' ? obj.score.final : (obj.searchScore ?? 0)
    hits.push({ name, version, description, score, keywords })
  }
  return hits
}
