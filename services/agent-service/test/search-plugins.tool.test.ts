// search_plugins 工具单测。
import { describe, expect, it, vi } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import {
  createSearchPluginsHandler,
  registerSearchPluginsTool,
} from '../src/business/tools/surface/search-plugins.tool'
import type { PluginHubService } from '../src/business/plugin-hub/plugin-hub.service'

describe('search_plugins tool', () => {
  it('调用 discoverPlugins', async () => {
    const hub = {
      discoverPlugins: vi.fn(async () => ({
        query: 'mem',
        hits: [{ source: 'npm', name: 'server-memory', packageRef: 'server-memory' }],
        loaded: {
          id: 'p1',
          name: 'mem',
          loaded: true,
          useCount: 0,
          toolCount: 1,
          tools: [{ name: 'read' }],
          status: 'connected',
        },
        evicted: 'old',
      })),
      getLoadedQueue: vi.fn(() => ['p1']),
    } as unknown as PluginHubService

    const registry = new ToolRegistry()
    registerSearchPluginsTool(registry, hub)
    const r = await registry
      .get('plugin::search')!
      .handler(
        { q: 'mem', loadRef: 'server-memory' },
        { requestId: 'r', signal: new AbortController().signal },
      )
    expect(hub.discoverPlugins).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'mem', loadRef: 'server-memory' }),
    )
    expect((r.content[0] as { text: string }).text).toContain('evicted')
  })

  it('source=github 透传并输出 rateLimited', async () => {
    const hub = {
      discoverPlugins: vi.fn(async () => ({
        query: 'skills',
        hits: [{ source: 'github', name: 'acme/skills', installRef: 'acme/skills', stars: 9 }],
        rateLimited: true,
      })),
      getLoadedQueue: vi.fn(() => []),
    } as unknown as PluginHubService

    const handler = createSearchPluginsHandler(hub)
    const r = await handler(
      { q: 'skills', source: 'github' },
      { requestId: 'r', signal: new AbortController().signal },
    )
    expect(hub.discoverPlugins).toHaveBeenCalledWith(
      expect.objectContaining({ q: 'skills', source: 'github' }),
    )
    const text = (r.content[0] as { text: string }).text
    expect(text).toContain('rateLimited')
    expect(text).toContain('acme/skills')
  })
})
