import { describe, expect, it } from 'vitest'
import { RunToolSurface } from '../src/agent/tools/tool-surface.js'
import { ToolRegistry } from '../src/agent/tools/registry.js'
import type { ToolDefinition } from '@waw/shared-types'

function mk(name: string, source: 'builtin' | 'mcp', pluginId?: string): ToolDefinition {
  return {
    name,
    description: `${name} 描述`,
    inputSchema: { type: 'object', properties: {} },
    source,
    pluginId,
    pluginName: pluginId,
  }
}

describe('RunToolSurface', () => {
  it('builtin 始终可见；扩展工具需 advertise 后才进 toOpenAiTools', () => {
    const reg = new ToolRegistry()
    reg.register(mk('a::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register(mk('x::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    const surface = new RunToolSurface(reg)
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toEqual(['a::builtin'])
    expect(surface.advertise(['x::ext'])).toEqual(['x::ext'])
    expect(
      surface
        .toOpenAiTools()
        .map((t) => t.function.name)
        .sort(),
    ).toEqual(['a::builtin', 'x::ext'])
  })

  it('disable 后工具从 toOpenAiTools 消失；enable 恢复；builtin 不可被 advertise 重复加入', () => {
    const reg = new ToolRegistry()
    reg.register(mk('a::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    reg.register(mk('x::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    const surface = new RunToolSurface(reg)
    surface.advertise(['x::ext'])
    surface.disable('x::ext')
    expect(surface.isDisabled('x::ext')).toBe(true)
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toEqual(['a::builtin'])
    expect(surface.enable(['x::ext'])).toEqual(['x::ext'])
    expect(
      surface
        .toOpenAiTools()
        .map((t) => t.function.name)
        .sort(),
    ).toEqual(['a::builtin', 'x::ext'])
    expect(surface.advertise(['a::builtin', 'x::ext', 'nope'])).toEqual(['x::ext'])
  })

  it('briefCatalog/searchBriefs 只含非内置并 support useCount 降序；detailFor 拒绝 builtin', () => {
    const reg = new ToolRegistry()
    reg.register(mk('b::ext', 'mcp', 'p2'), async () => ({ content: [{ type: 'text', text: '' }] }))
    reg.register(mk('a::ext', 'mcp', 'p1'), async () => ({ content: [{ type: 'text', text: '' }] }))
    reg.register(mk('z::builtin', 'builtin'), async () => ({
      content: [{ type: 'text', text: '' }],
    }))
    const usage = { getUseCount: (id: string) => (id === 'p1' ? 3 : 0) }
    const surface = new RunToolSurface(reg, usage)
    expect(surface.briefCatalog().map((b) => b.name)).toEqual(['a::ext', 'b::ext'])
    expect(
      surface
        .searchBriefs('ext', 20)
        .map((b) => b.name)
        .sort(),
    ).toEqual(['a::ext', 'b::ext'])
    expect(surface.searchBriefs('zzz')).toEqual([])
    expect(surface.detailFor('z::builtin')).toBeNull()
    expect(surface.detailFor('a::ext')?.advertised).toBe(false)
  })
})
