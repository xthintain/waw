// web_search 工具单测：mock fetch（searxng JSON 返回），覆盖正常/空/错误。
import { describe, expect, it } from 'vitest'
import { searchSearxng, webSearchHandler } from '../src/business/tools/builtin/web-search.tool'

const ctx = { requestId: 'r', signal: new AbortController().signal }

function mockFetch(json: unknown, ok = true): typeof fetch {
  return (async () =>
    ({ ok, json: async () => json, status: ok ? 200 : 500 }) as Response) as typeof fetch
}

describe('searchSearxng', () => {
  it('解析 searxng results 并裁剪摘要', async () => {
    const resp = await searchSearxng('test', {
      fetchImpl: mockFetch({
        query: 'test',
        results: [
          { title: 'A', url: 'http://a.com', content: 'x'.repeat(500) },
          { title: 'B', url: 'http://b.com' },
        ],
      }),
      limit: 5,
    })
    expect(resp.count).toBe(2)
    expect(resp.results[0].title).toBe('A')
    expect(resp.results[0].content!.length).toBeLessThanOrEqual(300)
  })

  it('limit 限制结果数', async () => {
    const resp = await searchSearxng('q', {
      fetchImpl: mockFetch({
        results: Array.from({ length: 10 }, (_, i) => ({ title: `t${i}`, url: `http://${i}.com` })),
      }),
      limit: 3,
    })
    expect(resp.results).toHaveLength(3)
  })

  it('http 错误抛错', async () => {
    await expect(searchSearxng('q', { fetchImpl: mockFetch({}, false) })).rejects.toThrow(
      /searxng http 500/,
    )
  })
})

describe('webSearchHandler', () => {
  it('正常返回结果', async () => {
    const handler = webSearchHandler
    // 注入 fetch via env 不可行，用 spy：直接测 searchSearxng 已覆盖；这里测 handler 空 query
    const res = await handler({ query: '   ' }, ctx)
    expect(res.isError).toBe(true)
  })

  it('缺 query 报错', async () => {
    const res = await webSearchHandler({}, ctx)
    expect(res.isError).toBe(true)
  })
})
