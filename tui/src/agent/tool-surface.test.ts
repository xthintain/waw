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

  it('carries the usage note on the wire alongside the description', () => {
    const reg = new ToolRegistry()
    reg.register({ ...builtin, description: 'what it is', usage: 'when to use it' }, handler)
    const shell = new RunToolSurface(reg)
      .toOpenAiTools()
      .find((t) => t.function.name === 'shell::exec')
    expect(shell?.function.description).toBe('what it is\n\n用法：when to use it')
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

describe('on-demand built-ins (desktop packs)', () => {
  /** Everything except the loop primitive is on demand in this fixture. */
  const onlyShellAlways = { isOnDemand: (name: string) => name !== 'shell::exec' }
  const calc: ToolDefinition = {
    name: 'misc::calc',
    description: '两个数的四则运算：a op b',
    inputSchema: { type: 'object', properties: { a: { type: 'number' } } },
    source: 'builtin',
    category: 'misc',
  }

  function surfaceWithCalc(): RunToolSurface {
    const reg = new ToolRegistry()
    reg.register(builtin, handler)
    reg.register(calc, handler)
    return new RunToolSurface(reg, undefined, undefined, onlyShellAlways)
  }

  it('keeps an on-demand tool out of tools[] until it is loaded', () => {
    const s = surfaceWithCalc()
    expect(s.toOpenAiTools().map((t) => t.function.name)).toContain('shell::exec')
    expect(s.toOpenAiTools().map((t) => t.function.name)).not.toContain('misc::calc')
    expect(s.isOnDemandUnloaded('misc::calc')).toBe(true)
  })

  it('searches briefs, loads the schema, and then offers it like a built-in', () => {
    const s = surfaceWithCalc()
    const briefs = s.onDemandBriefs('calc')
    expect(briefs).toEqual([{ name: 'misc::calc', brief: expect.stringContaining('四则') }])
    // Already-admitted tools are not search results: the model can see them.
    expect(s.onDemandBriefs('shell')).toEqual([])

    const { loaded, skipped } = s.onDemandDefinitions(['misc-calc'])
    expect(skipped).toEqual([])
    expect(loaded.map((d) => d.name)).toEqual(['misc::calc'])
    expect(s.toOpenAiTools().map((t) => t.function.name)).toContain('misc::calc')
    expect(s.isOnDemandUnloaded('misc::calc')).toBe(false)
    expect(s.admittedNames()).toContain('misc::calc')
  })

  it('explains a core tool instead of "loading" it', () => {
    const s = surfaceWithCalc()
    const { loaded, skipped } = s.onDemandDefinitions(['shell::exec', 'nope::x'])
    expect(loaded).toEqual([])
    expect(skipped.map((x) => x.name)).toEqual(['shell::exec', 'nope::x'])
    expect(skipped[0]?.reason).toContain('already available')
  })

  it('resolves the same loose spellings the executor resolves', () => {
    const s = surfaceWithCalc()
    expect(s.hasRegistered('misc-calc')).toBe(true)
    expect(s.hasRegistered('misc::calc')).toBe(true)
    expect(s.hasRegistered('other::tool')).toBe(false)
  })

  it('keeps a disabled or module-gated tool out of both search and load', () => {
    const reg = new ToolRegistry()
    reg.register(calc, handler)
    const gatedOff = { offers: () => false }
    const s = new RunToolSurface(reg, undefined, gatedOff, onlyShellAlways)
    expect(s.onDemandBriefs('calc')).toEqual([])
    expect(s.onDemandDefinitions(['misc::calc']).skipped[0]?.reason).toContain(
      'module is switched off',
    )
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
