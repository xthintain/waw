// search_tools / load_tools 单测。
import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../src/business/tools/surface/tool-registry'
import { RunToolSurface } from '../src/business/tools/surface/run-tool-surface'
import { registerSearchToolsTool } from '../src/business/tools/surface/search-tools.tool'
import { registerLoadToolsTool } from '../src/business/tools/surface/load-tools.tool'
import { BUILTIN_PLUGIN_ID, BUILTIN_PLUGIN_NAME } from '../src/business/tools/surface/builtin-ids'

describe('search_tools / load_tools', () => {
  function setup() {
    const registry = new ToolRegistry()
    registry.register(
      {
        name: 'misc::echo',
        description: 'builtin echo',
        inputSchema: { type: 'object', properties: {} },
        source: 'builtin',
        pluginId: BUILTIN_PLUGIN_ID,
        pluginName: BUILTIN_PLUGIN_NAME,
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    registry.register(
      {
        name: 'mcp_foo',
        description: 'foo from mcp',
        inputSchema: { type: 'object', properties: { x: { type: 'string' } }, required: ['x'] },
        source: 'mcp',
        pluginId: 'pid-1',
        pluginName: 'foo-mcp',
      },
      async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    )
    registerSearchToolsTool(registry)
    registerLoadToolsTool(registry)
    const surface = new RunToolSurface(registry)
    return { registry, surface }
  }

  it('search_tools 不含 builtin', async () => {
    const { registry, surface } = setup()
    const h = registry.get('tool::search')!
    const result = await h.handler(
      { q: 'misc::echo' },
      {
        requestId: 'r1',
        signal: AbortSignal.timeout(5000),
        toolSurface: surface,
      },
    )
    const text = result.content.find((c) => c.type === 'text')!.text
    const body = JSON.parse(text) as { hits: Array<{ name: string }> }
    expect(body.hits.every((h) => h.name !== 'misc::echo')).toBe(true)
  })

  it('search_tools 能搜到扩展工具', async () => {
    const { registry, surface } = setup()
    const h = registry.get('tool::search')!
    const result = await h.handler(
      { q: 'foo' },
      {
        requestId: 'r1',
        signal: AbortSignal.timeout(5000),
        toolSurface: surface,
      },
    )
    const text = result.content.find((c) => c.type === 'text')!.text
    const body = JSON.parse(text) as { hits: Array<{ name: string }> }
    expect(body.hits.map((x) => x.name)).toContain('mcp_foo')
  })

  it('load_tools 拒绝 builtin，加载扩展后 surface 可见', async () => {
    const { registry, surface } = setup()
    const h = registry.get('tool::load')!
    const deny = await h.handler(
      { name: 'misc::echo' },
      {
        requestId: 'r1',
        signal: AbortSignal.timeout(5000),
        toolSurface: surface,
      },
    )
    expect(deny.isError).toBe(true)

    const ok = await h.handler(
      { names: ['mcp_foo'] },
      {
        requestId: 'r1',
        signal: AbortSignal.timeout(5000),
        toolSurface: surface,
      },
    )
    expect(ok.isError).toBeFalsy()
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toContain('mcp_foo')
  })
})
