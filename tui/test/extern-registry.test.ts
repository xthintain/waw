/**
 * The external-tool registry — the plugin ecosystem's own catalogue.
 *
 * The plugin ecosystem is a MODULE OF ITS OWN, deliberately not mixed into the
 * built-in tool registry. Built-ins are always callable and never change; an
 * external tool must be discovered and then explicitly brought into the run
 * before the model can call it. Keeping the two catalogues apart is what makes
 * that boundary enforceable: this registry can only ever hold external tools,
 * so "is it external?" never has to be asked at the call site.
 *
 * `tool::search` reads the brief index; `tool::load` promotes a tool into the
 * run's advertised set. Both are BUILT-IN tools (they must always be available,
 * or the model could never reach anything external) — but the things they act
 * on live here.
 */
import { describe, expect, it } from 'vitest'
import { ExternRegistry } from '../src/plugin-hub/registry.js'
import type { ExternTool } from '../src/plugin-hub/types.js'

const tool = (name: string, over: Partial<ExternTool> = {}): ExternTool => ({
  name,
  description: `does ${name}`,
  inputSchema: { type: 'object', properties: {} },
  serverId: 'srv',
  serverName: 'srv',
  ...over,
})

describe('ExternRegistry — the external catalogue', () => {
  it('starts empty', () => {
    expect(new ExternRegistry().list()).toEqual([])
  })

  it('registers a tool and finds it by name', () => {
    const r = new ExternRegistry()
    r.register(tool('read_file'))
    expect(r.get('read_file')?.name).toBe('read_file')
    expect(r.get('nope')).toBeUndefined()
  })

  it('refuses a duplicate name rather than silently replacing it', () => {
    // Two servers offering the same tool name would make "which one ran?"
    // unanswerable, and the later registration would shadow the earlier one.
    const r = new ExternRegistry()
    r.register(tool('dup'))
    expect(() => r.register(tool('dup'))).toThrow(/already registered/i)
  })

  it('drops every tool of one server on unregister, and nothing else', () => {
    const r = new ExternRegistry()
    r.register(tool('a', { serverId: 's1' }))
    r.register(tool('b', { serverId: 's1' }))
    r.register(tool('c', { serverId: 's2' }))
    expect(r.unregisterServer('s1').sort()).toEqual(['a', 'b'])
    expect(r.list().map((t) => t.name)).toEqual(['c'])
  })
})

describe('ExternRegistry — search is a brief index, not the full schema', () => {
  it('finds by name and by description, case-insensitively', () => {
    const r = new ExternRegistry()
    r.register(tool('read_file', { description: 'Read a file from disk' }))
    r.register(tool('query_db', { description: 'Run SQL' }))
    expect(r.search('read').map((h) => h.name)).toEqual(['read_file'])
    expect(r.search('sql').map((h) => h.name)).toEqual(['query_db'])
    expect(r.search('READ')).toHaveLength(1)
  })

  it('returns a BRIEF — name and short description — never the schema', () => {
    // The whole point of search is to be cheap: a full inputSchema per hit would
    // spend the context that `load` exists to spend deliberately.
    const r = new ExternRegistry()
    r.register(
      tool('big', {
        description: 'x'.repeat(300),
        inputSchema: { type: 'object', properties: { a: { type: 'string', description: 'a' } } },
      }),
    )
    const [hit] = r.search('big')
    expect(hit!.name).toBe('big')
    expect(hit!.brief.length).toBeLessThanOrEqual(60)
    expect(hit!.serverName).toBe('srv')
    expect('inputSchema' in hit!).toBe(false)
  })

  it('collapses whitespace in the brief so one hit is one line', () => {
    const r = new ExternRegistry()
    r.register(tool('m', { description: 'line one\n\n  line two' }))
    expect(r.search('m')[0]!.brief).toBe('line one line two')
  })

  it('returns every tool for an empty query', () => {
    const r = new ExternRegistry()
    r.register(tool('a'))
    r.register(tool('b'))
    expect(r.search('')).toHaveLength(2)
  })

  it('orders by use count, most-used first, then by name', () => {
    // A tool the model actually reaches for should surface above one it has
    // never used, so search gets better the longer a session runs.
    const r = new ExternRegistry()
    r.register(tool('rare'))
    r.register(tool('often'))
    r.register(tool('never'))
    r.recordUse('often')
    r.recordUse('often')
    r.recordUse('rare')
    expect(r.search('').map((h) => h.name)).toEqual(['often', 'rare', 'never'])
  })

  it('clamps the limit and never returns more than asked', () => {
    const r = new ExternRegistry()
    for (let i = 0; i < 30; i++) r.register(tool(`t${i}`))
    expect(r.search('', 5)).toHaveLength(5)
    expect(r.search('', 999)).toHaveLength(30)
  })

  it('treats a non-positive or absurd limit as the default rather than crashing', () => {
    const r = new ExternRegistry()
    for (let i = 0; i < 30; i++) r.register(tool(`t${i}`))
    expect(r.search('', 0).length).toBeGreaterThan(0)
    expect(r.search('', -5).length).toBeGreaterThan(0)
    expect(r.search('', Number.NaN).length).toBeGreaterThan(0)
  })
})

describe('ExternRegistry — use counting drives the ordering', () => {
  it('counts uses per tool without touching unknown names', () => {
    const r = new ExternRegistry()
    r.register(tool('a'))
    r.recordUse('a')
    r.recordUse('a')
    r.recordUse('ghost')
    expect(r.useCount('a')).toBe(2)
    expect(r.useCount('ghost')).toBe(0)
  })

  it('reports 0 uses for a tool that has never run', () => {
    const r = new ExternRegistry()
    r.register(tool('fresh'))
    expect(r.useCount('fresh')).toBe(0)
  })
})
