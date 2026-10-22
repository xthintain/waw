/**
 * The connector contract — the half that makes a switch mean something.
 *
 * Every test here is about the OFF case, because ON is the case that already
 * worked. What is being pinned is that turning a module off changes BEHAVIOUR at
 * the moment of use, not just the panel's display.
 *
 * The other thing being pinned is that "off" differs per capability and the
 * difference is intentional — compaction stops deleting, markdown stops
 * rewriting, HITL stops blocking. A connector that returned the same shape for
 * all of them would be hiding exactly the decisions worth reviewing.
 */
import { describe, expect, it, vi } from 'vitest'
import { createConnectors } from './connectors.js'
import { ModuleRegistry } from './registry.js'
import type { Module } from './module.js'

/** A registry with the named modules, all on unless listed. */
function registryWith(ids: string[], off: string[] = []): ModuleRegistry {
  const r = new ModuleRegistry()
  for (const id of ids) {
    const m: Module<string> = { meta: { id, required: false, summary: id }, api: id }
    r.register(m, !off.includes(id))
  }
  return r
}

/** All the modules these connectors care about. */
const ALL = ['compaction', 'markdown', 'extern', 'shell', 'hitl', 'session', 'prompt']

function deps(off: string[] = [], over: Record<string, unknown> = {}) {
  return {
    registry: registryWith(ALL, off),
    compaction: {
      compact: vi.fn(() => ({ dropped: 2, before: 100, after: 80 })),
      extract: vi.fn(() => ({ dropped: 3, before: 100, after: 40, mode: 'extractive' as const })),
      count: vi.fn(() => 100),
    },
    markdown: vi.fn((t: string) => t.toUpperCase()),
    extern: {
      isLoaded: vi.fn(() => true),
      // The FULL shape, because the connector stands in for the hub at the
      // surface and the executor — a mock that satisfied a looser type would
      // prove nothing about that substitution.
      listLoaded: vi.fn(() => [
        {
          name: 'x',
          inputSchema: { type: 'object' as const },
          serverId: 's',
          serverName: 's',
        },
      ]),
      call: vi.fn(async () => ({ content: [{ type: 'text' as const, text: 'ok' }] })),
    },
    session: vi.fn(),
    ...over,
  }
}

describe('compaction', () => {
  it('compacts when on', () => {
    const c = createConnectors<'m'>(deps())
    expect(c.compaction.compact([], 1000)).toEqual({ dropped: 2, before: 100, after: 80 })
    expect(c.compaction.enabled()).toBe(true)
  })

  it('returns NULL when off — the same answer the caller already handles', () => {
    // Off and "under the threshold" are deliberately indistinguishable here:
    // both mean "send the messages as they are". Compaction DELETES information,
    // so the off-direction must be the one that deletes nothing.
    const c = createConnectors<'m'>(deps(['compaction']))
    expect(c.compaction.compact([], 1000)).toBeNull()
    expect(c.compaction.enabled()).toBe(false)
  })

  it('does not call the underlying compactor when off', () => {
    // The point of the connector: the work does not happen at all, rather than
    // happening and being discarded.
    const d = deps(['compaction'])
    const c = createConnectors<'m'>(d)
    c.compaction.compact([], 1000)
    expect(d.compaction.compact).not.toHaveBeenCalled()
  })

  it('extracts through the same gate, forwarding hard-limit options', () => {
    const d = deps()
    const c = createConnectors<'m'>(d)
    expect(c.compaction.extract?.([], 1000, 0.85, { hardLimit: true })).toEqual({
      dropped: 3,
      before: 100,
      after: 40,
      mode: 'extractive',
    })
    expect(d.compaction.extract).toHaveBeenCalledWith([], 1000, 0.85, { hardLimit: true })
  })

  it('does not extract when off', () => {
    const d = deps(['compaction'])
    const c = createConnectors<'m'>(d)
    expect(c.compaction.extract?.([], 1000, 0.85, { hardLimit: true })).toBeNull()
    expect(d.compaction.extract).not.toHaveBeenCalled()
  })

  it('reports a count of 0 when off', () => {
    const c = createConnectors<'m'>(deps(['compaction']))
    expect(c.compaction.count([])).toBe(0)
  })

  it('treats a missing IMPLEMENTATION the same as one switched off', () => {
    // A session with no compactor and a session that turned it off both mean
    // "not available", and a caller has no use for the difference.
    const c = createConnectors<'m'>({ registry: registryWith(ALL), compaction: undefined })
    expect(c.compaction.compact([], 1000)).toBeNull()
  })

  it('does NOT gate on a module that was never REGISTERED', () => {
    // The case that is easy to miss, and the one this got wrong first: a session
    // with no module system at all — a bare composition, a caller that predates
    // the manager — must keep working. An absent declaration means "nobody said",
    // not "off", and gating on it would silently strip compaction, the session
    // log and the rest from every such session.
    const c = createConnectors<'m'>({
      registry: new ModuleRegistry(), // empty: nothing declared
      compaction: {
        compact: () => ({ dropped: 1, before: 10, after: 9 }),
        count: () => 10,
      },
    })
    expect(c.compaction.compact([], 1000)).toEqual({ dropped: 1, before: 10, after: 9 })
    expect(c.markdown.normalize('hi')).toBe('hi') // no impl supplied here, so identity
  })

  it('gates ONLY when the module is registered and disabled', () => {
    // The rule, stated once: absent → usable, present+on → usable,
    // present+off → not usable.
    const empty = createConnectors<'m'>({
      registry: new ModuleRegistry(),
      session: () => {},
    })
    expect(empty.session.save('x')).toEqual({ saved: true })

    const off = createConnectors<'m'>({
      registry: registryWith(ALL, ['session']),
      session: () => {},
    })
    expect(off.session.save('x')).toEqual({ saved: false, reason: 'the session log is disabled' })
  })
})

describe('markdown', () => {
  it('normalizes when on', () => {
    const c = createConnectors<'m'>(deps())
    expect(c.markdown.normalize('hi')).toBe('HI')
  })

  it('is the IDENTITY when off, so raw text reaches the viewport', () => {
    // Normalizing anyway would make the switch cosmetic.
    const c = createConnectors<'m'>(deps(['markdown']))
    expect(c.markdown.normalize('hi')).toBe('hi')
    expect(c.markdown.enabled()).toBe(false)
  })
})

describe('extern', () => {
  it('reports loaded tools when on', () => {
    const c = createConnectors<'m'>(deps())
    expect(c.extern.isLoaded('x')).toBe(true)
    expect(c.extern.listLoaded().map((t) => t.name)).toEqual(['x'])
  })

  it('reports NOTHING loaded when off', () => {
    // The catalogue becomes unreachable without any call site knowing about the
    // switch: `tool::load` cannot admit what it cannot see.
    const c = createConnectors<'m'>(deps(['extern']))
    expect(c.extern.isLoaded('x')).toBe(false)
    expect(c.extern.listLoaded()).toEqual([])
  })

  it('REFUSES a call when off, with a reason naming the switch', () => {
    // Not an empty result — a refusal. An empty result would look like a tool
    // that ran and returned nothing.
    const c = createConnectors<'m'>(deps(['extern']))
    return expect(c.extern.call('x', {})).rejects.toThrow(/catalogue is disabled/)
  })

  it('calls through when on', async () => {
    const c = createConnectors<'m'>(deps())
    await expect(c.extern.call('x', {})).resolves.toEqual({
      content: [{ type: 'text', text: 'ok' }],
    })
  })
})

describe('hitl', () => {
  it('requires approval when on', () => {
    const c = createConnectors<'m'>(deps())
    expect(c.hitl.required()).toBe(true)
  })

  it('does NOT require it when off — a gate that is off does not block', () => {
    // The one switch that removes a safety net rather than a convenience. Named
    // `required()` rather than `enabled()` so a call site reads as what it means.
    const c = createConnectors<'m'>(deps(['hitl']))
    expect(c.hitl.required()).toBe(false)
  })
})

describe('session', () => {
  it('saves and reports that it did', () => {
    const d = deps()
    const c = createConnectors<'m'>(d)
    expect(c.session.save('payload')).toEqual({ saved: true })
    expect(d.session).toHaveBeenCalledWith('payload')
  })

  it('does not save when off, and SAYS SO', () => {
    // Silence here would make "the log is off" and "the log is broken"
    // indistinguishable to the caller.
    const d = deps(['session'])
    const c = createConnectors<'m'>(d)
    expect(c.session.save('payload')).toEqual({
      saved: false,
      reason: 'the session log is disabled',
    })
    expect(d.session).not.toHaveBeenCalled()
  })
})

describe('prompt', () => {
  it('adds the project block when on', () => {
    const c = createConnectors<'m'>(deps())
    expect(c.prompt.build('base', 'project')).toBe('base\n\nproject')
  })

  it('returns the base prompt alone when off', () => {
    const c = createConnectors<'m'>(deps(['prompt']))
    expect(c.prompt.build('base', 'project')).toBe('base')
  })
})

describe('the switch is read at the moment of use', () => {
  it('follows a change made AFTER the connectors were built', () => {
    // The property that makes this a connector rather than a copy: a boolean
    // captured at composition time would never see a later flip, which is
    // exactly what `deps.autoCompact` was.
    const d = deps()
    const c = createConnectors<'m'>(d)
    expect(c.markdown.normalize('hi')).toBe('HI')
    d.registry.setEnabled('markdown', false)
    expect(c.markdown.normalize('hi')).toBe('hi')
  })

  it('follows a module turned back ON', () => {
    const d = deps(['compaction'])
    const c = createConnectors<'m'>(d)
    expect(c.compaction.compact([], 1000)).toBeNull()
    d.registry.setEnabled('compaction', true)
    expect(c.compaction.compact([], 1000)).toEqual({ dropped: 2, before: 100, after: 80 })
  })

  it('does not cache the answer between calls', () => {
    const d = deps()
    const c = createConnectors<'m'>(d)
    c.markdown.normalize('a')
    d.registry.setEnabled('markdown', false)
    c.markdown.normalize('b')
    expect(d.markdown).toHaveBeenCalledTimes(1)
  })
})
