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
    const tools = s.toOpenAiTools()
    const shell = tools.find((t) => t.function.name === 'shell::exec')
    expect(shell?.function.parameters.required).toContain('description')
    expect(tools.map((t) => t.function.name)).toContain('shell::exec')
    expect(tools.map((t) => t.function.name)).not.toContain('plugin::x')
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

describe('the tool gate is asked at the moment of USE, not only when advertising', () => {
  /** The gate the composition builds: `shell::exec` is refused while shell is off. */
  const gateOffForShell = { offers: (name: string) => name !== 'shell::exec' }

  it('hides a gated tool from the model', () => {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg, undefined, gateOffForShell)
    expect(s.toOpenAiTools().map((t) => t.function.name)).not.toContain('shell::exec')
  })

  it('reports a gated tool as DISABLED, so the executor refuses it', () => {
    // The gap this covers: gating only the advertise path hid the tool while
    // leaving it callable. `ToolExecutor.call` consults `isDisabled`, so the
    // decision has to be visible here or a switched-off module still runs —
    // reachable from resumed history, a plugin, or a hand-built request.
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    const s = new RunToolSurface(reg, undefined, gateOffForShell)
    expect(s.isDisabled('shell::exec')).toBe(true)
  })

  it('leaves ungated tools alone', () => {
    const reg = new ToolRegistry()
    reg.register(plugin, handler)
    const s = new RunToolSurface(reg, undefined, gateOffForShell)
    expect(s.isDisabled('plugin::x')).toBe(false)
  })

  it('disables nothing when no gate is supplied', () => {
    // A caller that predates the module system must keep working unchanged.
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    const s = new RunToolSurface(reg)
    expect(s.isDisabled('shell::exec')).toBe(false)
  })
})
