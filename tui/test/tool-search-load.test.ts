import { describe, expect, it } from 'vitest'
import { createSearchToolsHandler } from '../src/agent/tools/tool-search.tool.js'
import { createLoadToolsHandler } from '../src/agent/tools/tool-load.tool.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'

const def = { description: 'd', inputSchema: { type: 'object', properties: {} } as const }

describe('tool::search / tool::load', () => {
  it('search：空 q 报错；命中非内置简要；builtin 不含', async () => {
    const reg = new ToolRegistry()
    reg.register({ name: 'p::a', source: 'mcp', pluginId: 'pl', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register({ name: 'a::builtin', source: 'builtin', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const surface = new RunToolSurface(reg)
    const h = createSearchToolsHandler(reg)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const empty = await h({ q: '' }, ctx)
    expect(empty.isError).toBe(true)
    const hits = await h({ q: 'p::a' }, ctx)
    expect(JSON.stringify(hits.content)).toContain('p::a')
    expect(JSON.stringify(hits.content)).not.toContain('a::builtin')
  })

  it('load：builtin 拒绝；扩展工具 advertise 成功且 detailFor 返回 advertised=true', async () => {
    const reg = new ToolRegistry()
    reg.register({ name: 'p::a', source: 'mcp', pluginId: 'pl', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register({ name: 'a::builtin', source: 'builtin', ...def }, async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const surface = new RunToolSurface(reg)
    const hub = {
      ensureToolAvailable: async (n: string) => {
        if (n === 'p::a') return
      },
    } as never
    const h = createLoadToolsHandler(reg, hub)
    const ctx = {
      requestId: 'r',
      signal: new AbortController().signal,
      toolSurface: surface,
    } as never
    const builtin = await h({ names: ['a::builtin'] }, ctx)
    expect(String((builtin.content[0] as { text: string }).text)).toContain('内置工具')
    const ok = await h({ names: ['p::a'] }, ctx)
    expect(surface.isAdvertised('p::a')).toBe(true)
    expect(String((ok.content[0] as { text: string }).text)).toContain('"advertised": true')
  })
})
