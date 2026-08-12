// npm-search 单测：映射 registry 响应；空查询短路。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { searchNpmPackages } from '../src/business/plugin-hub/npm-search'

describe('searchNpmPackages', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('空查询返回 []', async () => {
    expect(await searchNpmPackages('')).toEqual([])
    expect(await searchNpmPackages('  ')).toEqual([])
  })

  it('合并主查询与 mcp 偏置结果并按分数排序', async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url)
      const isBoost = u.includes(encodeURIComponent('browser mcp'))
      const body = isBoost
        ? {
            objects: [
              {
                package: {
                  name: 'browser-use-mcp',
                  version: '1.0.0',
                  description: 'MCP browser',
                  keywords: ['mcp'],
                },
                score: { final: 0.9 },
              },
            ],
          }
        : {
            objects: [
              {
                package: { name: 'browserify', version: '17.0.0', description: 'bundle' },
                score: { final: 0.5 },
              },
              {
                package: {
                  name: 'browser-use-mcp',
                  version: '1.0.0',
                  description: 'MCP browser',
                  keywords: ['mcp'],
                },
                score: { final: 0.7 },
              },
            ],
          }
      return {
        ok: true,
        json: async () => body,
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    const hits = await searchNpmPackages('browser', 8)
    expect(hits[0]?.name).toBe('browser-use-mcp')
    expect(hits[0]?.score).toBe(0.9)
    expect(hits.some((h) => h.name === 'browserify')).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('查询已含 mcp 时不二次请求', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        objects: [
          {
            package: { name: 'foo-mcp', version: '0.1.0' },
            score: { final: 0.8 },
          },
        ],
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const hits = await searchNpmPackages('foo mcp', 5)
    expect(hits).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
