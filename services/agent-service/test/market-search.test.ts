import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { searchMarket } from '../src/business/plugin-hub/market-search'
import { clearMarketCache } from '../src/business/plugin-hub/search-cache'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('market-search', () => {
  beforeEach(() => {
    clearMarketCache()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('并行聚合四个源，并按 source:installRef 去重', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('api.github.com')) {
          return jsonResponse({
            items: [
              {
                full_name: 'acme/mcp-server',
                html_url: 'https://github.com/acme/mcp-server',
                description: 'an mcp server',
                stargazers_count: 42,
                pushed_at: '2026-10-01T00:00:00Z',
                topics: ['mcp'],
                default_branch: 'main',
              },
            ],
          })
        }
        if (url.includes('registry.modelcontextprotocol.io')) {
          return jsonResponse({
            servers: [
              {
                server: {
                  name: 'io.acme/files',
                  description: 'files server',
                  version: '1.2.3',
                  repository: { url: 'https://github.com/acme/files' },
                  packages: [
                    {
                      registryType: 'npm',
                      identifier: '@acme/files-mcp',
                      version: '1.2.3',
                      transport: { type: 'stdio' },
                    },
                  ],
                },
              },
            ],
          })
        }
        if (url.includes('clawhub.ai')) {
          return jsonResponse({
            results: [
              {
                slug: 'pdf',
                displayName: 'PDF',
                summary: 'pdf skill',
                version: '1.0.0',
                ownerHandle: 'acme',
                canonicalUrl: '/acme/skills/pdf',
                stats: { downloads: 12, stars: 3 },
              },
            ],
          })
        }
        if (url.includes('registry.npmjs.org')) {
          return jsonResponse({
            objects: [
              {
                package: {
                  name: 'acme-tool',
                  version: '0.1.0',
                  description: 'npm tool',
                  keywords: ['mcp'],
                },
                score: { final: 0.9 },
              },
            ],
          })
        }
        return new Response('not found', { status: 404 })
      }),
    )

    const result = await searchMarket({ q: 'files' })
    expect(result.query).toBe('files')
    expect(result.hits.map((h) => h.source).sort()).toEqual([
      'clawhub',
      'github',
      'mcp-registry',
      'npm',
    ])
    const github = result.hits.find((h) => h.source === 'github')!
    expect(github.installRef).toBe('acme/mcp-server')
    expect(github.stars).toBe(42)
    const registry = result.hits.find((h) => h.source === 'mcp-registry')!
    expect(registry.installRef).toBe('@acme/files-mcp')
    expect(registry.meta?.installable).toBe(true)
    const clawhub = result.hits.find((h) => h.source === 'clawhub')!
    expect(clawhub.installRef).toBe('acme/pdf')
    expect(clawhub.kind).toBe('skill')
  })

  it('单源失败不影响其它源，并在 errors 中报告', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('registry.npmjs.org')) return new Response('boom', { status: 500 })
        if (url.includes('api.github.com')) {
          return jsonResponse({ items: [] })
        }
        return jsonResponse({ servers: [], results: [] })
      }),
    )

    const result = await searchMarket({ q: 'anything', sources: ['npm', 'github'] })
    expect(result.hits).toEqual([])
    expect(result.errors?.some((e) => e.source === 'npm')).toBe(true)
  })

  it('GitHub 限速时标记 rateLimited', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('api.github.com')) {
          return new Response('rate limited', { status: 403 })
        }
        return jsonResponse({})
      }),
    )

    const result = await searchMarket({ q: 'mcp', sources: ['github'] })
    expect(result.rateLimited).toBe(true)
    expect(result.hits).toEqual([])
  })

  it('stars 排序把高星条目排前面', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          items: [
            { full_name: 'a/low', stargazers_count: 1 },
            { full_name: 'b/high', stargazers_count: 100 },
          ],
        }),
      ),
    )

    const result = await searchMarket({ q: 'mcp', sources: ['github'], sort: 'stars' })
    expect(result.hits[0]?.installRef).toBe('b/high')
  })
})
