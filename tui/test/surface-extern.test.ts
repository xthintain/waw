/**
 * A loaded external tool must actually become callable — it has to appear in the
 * model's `tools[]`.
 *
 * `tool::load` admitting a name to the hub is only half the job. The model can
 * only call what it can SEE, so the run's advertised tool list must include the
 * loaded external tools as well as the built-ins. Without this the whole
 * search/load flow is a no-op: the model loads a tool, then finds it absent from
 * the schema list and gives up.
 *
 * Built-ins are always present. External tools appear only once loaded — that
 * asymmetry IS the context budget the split exists to protect.
 */
import { describe, expect, it } from 'vitest'
import { RunToolSurface } from '../src/agent/tool-surface.js'
import { ToolRegistry } from '../src/agent/tool-registry.js'

function setup(loaded: string[] = []) {
  const registry = new ToolRegistry()
  registry.register(
    {
      name: 'shell::exec',
      description: 'run a command',
      inputSchema: { type: 'object', properties: {} },
      source: 'builtin',
    },
    async () => ({ content: [{ type: 'text', text: '' }] }),
  )
  const extern = {
    isLoaded: (n: string) => loaded.includes(n),
    listLoaded: () =>
      loaded.map((n) => ({
        name: n,
        description: `${n} from a plugin`,
        inputSchema: { type: 'object', properties: { p: { type: 'string' } } },
        serverId: 's',
        serverName: 's',
      })),
  }
  const surface = new RunToolSurface(registry, extern)
  return { registry, surface, extern }
}

describe('RunToolSurface — external tools join the advertised list only when loaded', () => {
  it('always advertises the built-ins', () => {
    const { surface } = setup()
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).toContain('shell::exec')
  })

  it('does NOT advertise an external tool that is not loaded', () => {
    const { surface } = setup([])
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).not.toContain('read_file')
  })

  it('advertises an external tool once it is loaded', () => {
    // The point of the whole flow.
    const { surface } = setup(['read_file'])
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names).toContain('read_file')
  })

  it('carries the real schema, so the model can fill the arguments', () => {
    const { surface } = setup(['read_file'])
    const t = surface.toOpenAiTools().find((x) => x.function.name === 'read_file')
    expect(t!.function.parameters).toHaveProperty('properties.p')
  })

  it('advertises a loaded external tool even though it is absent from the registry', () => {
    // External tools live in the plugin hub, never in the built-in registry —
    // that separation is the design, so the surface must not require them there.
    const { surface, registry } = setup(['read_file'])
    expect(registry.get('read_file')).toBeUndefined()
    expect(surface.toOpenAiTools().map((t) => t.function.name)).toContain('read_file')
  })

  it('works with no plugin hub at all', () => {
    const registry = new ToolRegistry()
    registry.register(
      { name: 'a', inputSchema: { type: 'object' }, source: 'builtin' },
      async () => ({ content: [] }),
    )
    expect(() => new RunToolSurface(registry).toOpenAiTools()).not.toThrow()
  })

  it('does not duplicate a name that is somehow in both catalogues', () => {
    // Defensive: one entry per name, or the provider rejects the whole request.
    const { surface, registry } = setup(['shell::exec'])
    const names = surface.toOpenAiTools().map((t) => t.function.name)
    expect(names.filter((n) => n === 'shell::exec')).toHaveLength(1)
    expect(registry.get('shell::exec')).toBeDefined()
  })

  it('reports loaded external tools in the status snapshot', () => {
    // `/tools` needs to show which external tools are live in this run.
    const { surface } = setup(['read_file'])
    expect(surface.statusSnapshot().externa).toContain('read_file')
  })
})
