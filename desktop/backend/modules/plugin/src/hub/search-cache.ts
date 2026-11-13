// 市场搜索用的进程内 TTL 缓存：GitHub 匿名限速 10 req/min，连续敲键必须命中缓存。
const DEFAULT_TTL_MS = 5 * 60_000
const MAX_ENTRIES = 500

interface CacheEntry {
  at: number
  value: unknown
}

const cache = new Map<string, CacheEntry>()

export async function cached<T>(
  key: string,
  fn: () => Promise<T>,
  ttlMs = DEFAULT_TTL_MS,
): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T
  const value = await fn()
  if (cache.size >= MAX_ENTRIES) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
    if (oldest) cache.delete(oldest[0])
  }
  cache.set(key, { at: Date.now(), value })
  return value
}

/** 测试用：清空缓存 */
export function clearMarketCache(): void {
  cache.clear()
}
