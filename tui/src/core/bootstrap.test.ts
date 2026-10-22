/**
 * The bootstrap contract.
 *
 * The tests that matter are the FALLBACKS. A manager that works is the easy case;
 * a manager that is missing, throws, or produces an unusable set is the one that
 * decides whether a user who broke their plugin directory can still use the
 * program. Each of those is pinned separately, because they fail through
 * different code paths.
 */
import { describe, expect, it, vi } from 'vitest'
import { bootstrap, managerFrom } from './bootstrap.js'
import type { BootstrapDeps, CoreManagerFactory } from './bootstrap.js'
import { ModuleRegistry } from './registry.js'
import type { Module } from './module.js'

const mod = (id: string, required = false): Module<string> => ({
  meta: { id, required, summary: `the ${id} module` },
  api: id,
})

/** The built-ins, as the fallback would register them. */
const builtins = (r: ModuleRegistry) => {
  r.register(mod('llm', true))
  r.register(mod('runner', true))
}

function deps(over: Partial<BootstrapDeps> = {}): BootstrapDeps {
  return {
    loadManager: async () => managerFrom([mod('llm', true), mod('runner', true)]),
    registerFallback: builtins,
    ...over,
  }
}

describe('a working manager', () => {
  it('fills the registry and reports that it did', async () => {
    const res = await bootstrap(deps())
    expect(res.via).toBe('manager')
    expect(res.reason).toBe('')
    expect(res.registry.list().map((m) => m.id)).toEqual(['llm', 'runner'])
  })

  it('reports what the manager logged', async () => {
    // A manager's log is the only account of what it did — it must survive.
    const manager: CoreManagerFactory = ({ modules, log }) => {
      log('info', 'registering the built-ins')
      modules.register(mod('llm', true))
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.log).toEqual(['info: registering the built-ins'])
  })

  it('accepts an async manager', async () => {
    const manager: CoreManagerFactory = async ({ modules }) => {
      await Promise.resolve()
      modules.register(mod('llm', true))
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.via).toBe('manager')
  })
})

describe('falling back', () => {
  it('when no manager is installed', async () => {
    const res = await bootstrap(deps({ loadManager: async () => undefined }))
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/no core manager/)
    expect(res.registry.list().map((m) => m.id)).toEqual(['llm', 'runner'])
  })

  it('when the manager cannot be LOADED', async () => {
    // A syntax error in the plugin file, a missing import — the program must
    // still start.
    const res = await bootstrap(
      deps({
        loadManager: async () => {
          throw new Error('unexpected token')
        },
      }),
    )
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/could not be loaded: unexpected token/)
    expect(res.registry.has('llm')).toBe(true)
  })

  it('when the manager THROWS while filling the registry', async () => {
    const manager: CoreManagerFactory = ({ modules }) => {
      modules.register(mod('llm', true))
      throw new Error('boom')
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/failed: boom/)
  })

  it('discards a half-filled registry rather than adding to it', async () => {
    // A manager that registered one module then threw would otherwise leave a set
    // that is neither its own nor the built-ins' — and nothing could reason about
    // which is which.
    const manager: CoreManagerFactory = ({ modules }) => {
      modules.register(mod('half'))
      throw new Error('boom')
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.registry.list().map((m) => m.id)).toEqual(['llm', 'runner'])
    expect(res.registry.has('half')).toBe(false)
  })

  it('when the manager registers nothing at all', async () => {
    // The loudest possible failure — a program with no modules — must not be
    // reported as success.
    const res = await bootstrap(deps({ loadManager: async () => () => {} }))
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/registered no modules/)
  })

  it('when the manager disables something required', async () => {
    // Not a degraded mode: the set would fail later, further from the cause.
    const manager: CoreManagerFactory = ({ modules }) => {
      modules.register(mod('llm', true), false)
      modules.register(mod('runner', true))
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/unusable set/)
    expect(res.reason).toMatch(/llm is required/)
  })

  it('when the manager leaves a dependency unsatisfied', async () => {
    const manager: CoreManagerFactory = ({ modules }) => {
      modules.register(mod('llm', true))
      modules.register({
        ...mod('compaction'),
        meta: { id: 'compaction', required: false, summary: 'c', needs: ['ghost'] },
      })
    }
    const res = await bootstrap(deps({ loadManager: async () => manager }))
    expect(res.via).toBe('fallback')
    expect(res.reason).toMatch(/needs ghost/)
  })

  it('REPORTS a manager that is present and broken', async () => {
    // A session quietly missing its manager is one whose behaviour nobody could
    // explain — the report is not optional.
    const onDegraded = vi.fn()
    await bootstrap(
      deps({
        loadManager: async () => {
          throw new Error('unexpected token')
        },
        onDegraded,
      }),
    )
    expect(onDegraded).toHaveBeenCalledWith(expect.stringMatching(/could not be loaded/))
  })

  it('stays SILENT when no manager was ever installed', async () => {
    // The ordinary first-run state, not a degradation. Announcing it would open
    // every fresh session with a message about a file that was never meant to
    // exist, and train people to ignore the message that matters.
    const onDegraded = vi.fn()
    const res = await bootstrap(deps({ loadManager: async () => undefined, onDegraded }))
    expect(onDegraded).not.toHaveBeenCalled()
    expect(res.noteworthy).toBe(false)
    expect(res.via).toBe('fallback')
  })

  it('marks a broken manager as noteworthy and an absent one as not', async () => {
    const absent = await bootstrap(deps({ loadManager: async () => undefined }))
    const broken = await bootstrap(
      deps({
        loadManager: async () => {
          throw new Error('x')
        },
      }),
    )
    expect(absent.noteworthy).toBe(false)
    expect(broken.noteworthy).toBe(true)
  })

  it('always leaves a usable registry, whatever failed', async () => {
    // The property that matters to every caller: after bootstrap there is always
    // something to run.
    const failures: Array<() => Promise<CoreManagerFactory | undefined>> = [
      async () => undefined,
      async () => {
        throw new Error('x')
      },
      async () => () => {
        throw new Error('y')
      },
      async () => () => {},
    ]
    for (const loadManager of failures) {
      const res = await bootstrap(deps({ loadManager }))
      expect(res.via).toBe('fallback')
      expect(res.registry.list().length).toBeGreaterThan(0)
      expect(res.registry.validate()).toEqual([])
    }
  })
})

describe('the manager is not duplicated by the fallback', () => {
  it('registers the built-ins ONLY through the manager when it works', async () => {
    // If both ran, every id would collide and the registry would throw — so a
    // working manager must mean the fallback never touches the registry.
    const registerFallback = vi.fn()
    const res = await bootstrap(deps({ registerFallback }))
    expect(res.via).toBe('manager')
    expect(registerFallback).not.toHaveBeenCalled()
  })
})
