import { describe, expect, it } from 'vitest'
import { ToolRegistry } from './tool-registry.js'
import { RunToolSurface } from './tool-surface.js'
import type { ToolDefinition, ToolHandler } from './types.js'

const builtin: ToolDefinition = {
  name: 'shell::exec',
  inputSchema: { type: 'object' },
  source: 'builtin',
  category: 'shell',
}
const plugin: ToolDefinition = {
  name: 'plugin::x',
  inputSchema: { type: 'object' },
  source: 'plugin',
}
const handler: ToolHandler = async () => ({ content: [{ type: 'text', text: 'ok' }] })

describe('RunToolSurface', () => {
  it('shows builtins always, plugins only when advertised', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg)
    const tools = s.toOpenAiTools().map((t) => t.function.name)
    expect(tools).toContain('shell::exec')
    expect(tools).not.toContain('plugin::x')
    s.advertise(['plugin::x'])
    expect(s.toOpenAiTools().map((t) => t.function.name)).toContain('plugin::x')
  })

  it('disables and re-enables tools', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    const s = new RunToolSurface(reg)
    expect(s.isDisabled('shell::exec')).toBe(false)
    s.disable('shell::exec')
    expect(s.isDisabled('shell::exec')).toBe(true)
    expect(s.toOpenAiTools().map((t) => t.function.name)).not.toContain('shell::exec')
    expect(s.enable(['shell::exec'])).toEqual(['shell::exec'])
  })

  it('exposes a snapshot and search', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg)
    expect(s.statusSnapshot().builtins).toContain('shell::exec')
    expect(s.detailFor('shell::exec')?.name).toBe('shell::exec')
    expect(s.searchBriefs('shell')[0]?.name).toBe('shell::exec')
  })
})
