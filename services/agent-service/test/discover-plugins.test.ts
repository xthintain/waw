// discoverPlugins：source=github 时只走 GitHub（已安装 + 仓库），不触发 npm。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverPlugins } from '../src/business/plugin-hub/plugin-hub-install'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'
import { clearMarketCache } from '../src/business/plugin-hub/search-cache'

function makeSvc() {
  return {
    store: { load: () => [] },
    isLoaded: () => false,
    getUseCount: () => 0,
  } as unknown as PluginHubService
}

function githubResponse(items: unknown[], status = 200): Response {
  return new Response(JSON.stringify({ items }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('discoverPlugins github source', () => {
  beforeEach(() => clearMarketCache())
  afterEach(() => vi.unstubAllGlobals())

  it('source=github 返回仓库命中且不请求 npm', async () => {
    const fetchMock = vi.fn(async () =>
      githubResponse([
        {
          full_name: 'acme/skills',
          html_url: 'https://github.com/acme/skills',
          description: 'skill book',
          stargazers_count: 128,
          pushed_at: '2026-10-01T00:00:00Z',
          default_branch: 'main',
        },
      ]),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await discoverPlugins(makeSvc(), {
      q: 'skills',
      source: 'github',
      limit: 5,
    })

    expect(result.hits).toEqual([
      expect.objectContaining({
        source: 'github',
        installRef: 'acme/skills',
        stars: 128,
        repoUrl: 'https://github.com/acme/skills',
      }),
    ])
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining('api.github.com/search/repositories'),
    ])
  })

  it('source=clawhub 返回 skill 命中且不请求 npm / GitHub', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            results: [
              {
                slug: 'pdf',
                ownerHandle: 'awspace',
                displayName: 'Pdf',
                summary: 'PDF toolkit',
                canonicalUrl: '/awspace/skills/pdf',
                stats: { downloads: 51596, stars: 66 },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const result = await discoverPlugins(makeSvc(), {
      q: 'pdf',
      source: 'clawhub',
      limit: 5,
    })

    expect(result.hits).toEqual([
      expect.objectContaining({
        source: 'clawhub',
        installRef: 'awspace/pdf',
        kind: 'skill',
        stars: 66,
      }),
    ])
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      expect.stringContaining('clawhub.ai/api/v1/search'),
    ])
  })

  it('GitHub 限速时返回 rateLimited 而不是抛错', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('rate limited', { status: 403 })),
    )
    const result = await discoverPlugins(makeSvc(), { q: 'skills', source: 'github' })
    expect(result.hits).toEqual([])
    expect(result.rateLimited).toBe(true)
  })
})
