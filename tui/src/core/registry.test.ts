/**
 * The registry contract: registration, the required rule, validation before
 * anything starts, and disposal that cannot be taken down by one bad module.
 *
 * The tests that matter most are the REFUSALS — a manager that boots without its
 * LLM and fails three screens later is worse than one that will not boot at all,
 * and "worse" is invisible unless it is pinned.
 */
import { describe, expect, it, vi } from 'vitest'
import { ModuleRegistry } from './registry.js'
import type { Module, ModuleCtx, ModuleOwns } from './module.js'

/** A module that records what happened to it. */
function mod<T>(
  id: string,
  opts: {
    required?: boolean
    needs?: string[]
    owns?: ModuleOwns
    api?: T
    init?: (ctx: ModuleCtx) => void
    start?: () => void
    dispose?: () => void
  } = {},
): Module<T> {
  return {
    meta: {
      id,
      required: opts.required ?? false,
      summary: `the ${id} module`,
      needs: opts.needs,
      ...(opts.owns ? { owns: opts.owns } : {}),
    },
    api: (opts.api ?? { id }) as T,
    init: opts.init,
    start: opts.start,
    dispose: opts.dispose,
  }
}

describe('registration', () => {
  it('registers and reports presence', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    expect(r.has('llm')).toBe(true)
    expect(r.has('nope')).toBe(false)
  })

  it('hands back the module api', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { api: { name: 'deepseek' } }))
    expect(r.get<{ name: string }>('llm')?.name).toBe('deepseek')
  })

  it('returns undefined for an absent module rather than throwing', () => {
    // A consumer that can degrade must be able to ask. The required ones are
    // already guaranteed by validate().
    const r = new ModuleRegistry()
    expect(r.get('nope')).toBeUndefined()
  })

  it('refuses a duplicate id', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    expect(() => r.register(mod('llm'))).toThrow(/already registered/)
  })

  it('lists what it holds, in registration order', () => {
    const r = new ModuleRegistry()
    r.register(mod('a'))
    r.register(mod('b'))
    expect(r.list().map((m) => m.id)).toEqual(['a', 'b'])
  })
})

describe('the required rule', () => {
  it('reports a required module that is disabled', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }), false)
    expect(r.validate()).toEqual([{ kind: 'disabled-required', id: 'llm' }])
  })

  it('says it in one line', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }), false)
    expect(r.explain()).toEqual(['llm is required and cannot be disabled'])
  })

  it('is happy when a required module is enabled', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }))
    expect(r.validate()).toEqual([])
  })

  it('refuses to disable a required module once running', () => {
    // After start the program has already committed to needing it; taking it
    // away mid-flight is a different operation than declining to boot.
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }))
    return r.startAll().then(() => {
      const res = r.setEnabled('llm', false)
      expect(res.ok).toBe(false)
      expect(res.reason).toMatch(/required/)
    })
  })

  it('allows disabling a required module BEFORE start, so the boot can refuse', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }))
    expect(r.setEnabled('llm', false).ok).toBe(true)
    expect(r.validate()[0]?.kind).toBe('disabled-required')
  })
})

describe('dependencies', () => {
  it('reports a declared dependency that is not registered', () => {
    const r = new ModuleRegistry()
    r.register(mod('compaction', { needs: ['llm'] }))
    expect(r.validate()).toEqual([{ kind: 'missing', id: 'llm', neededBy: 'compaction' }])
  })

  it('reports a dependency that is present but disabled', () => {
    // Reached by REGISTERING it off, not by disabling it later: `setEnabled`
    // refuses that change (see the test below), so this set can only be built at
    // registration. `validate()` still has to report it — it is the answer for
    // "why will this not boot", whatever produced the set.
    const r = new ModuleRegistry()
    r.register(mod('llm'), false)
    r.register(mod('compaction', { needs: ['llm'] }))
    expect(r.validate()).toEqual([
      { kind: 'disabled-dependency', id: 'llm', neededBy: 'compaction' },
    ])
  })

  it('says the dependency problem in one line', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'), false)
    r.register(mod('compaction', { needs: ['llm'] }))
    expect(r.explain()).toEqual(['compaction needs llm, which is disabled'])
  })

  it('does not police a dependency of a module that is itself off', () => {
    // A disabled module's needs are not live; complaining would make turning
    // something off produce errors about what it would have wanted.
    const r = new ModuleRegistry()
    r.register(mod('llm'), false)
    r.register(mod('compaction', { needs: ['llm'] }), false)
    expect(r.validate()).toEqual([])
  })

  it('refuses to disable something another enabled module needs', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    r.register(mod('compaction', { needs: ['llm'] }))
    const res = r.setEnabled('llm', false)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/compaction/)
  })

  it('reports EVERY problem, not just the first', () => {
    // Two disabled required modules should give two reasons in one run.
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }), false)
    r.register(mod('runner', { required: true }), false)
    expect(r.validate()).toHaveLength(2)
  })
})

describe('lifecycle ordering', () => {
  it('inits every module, starts only the enabled ones', async () => {
    const events: string[] = []
    const r = new ModuleRegistry()
    r.register(
      mod('on', {
        init: () => void events.push('init:on'),
        start: () => void events.push('start:on'),
      }),
    )
    r.register(
      mod('off', {
        init: () => void events.push('init:off'),
        start: () => void events.push('start:off'),
      }),
      false,
    )
    await r.initAll()
    await r.startAll()
    // init runs for BOTH — a module off today may be turned on later without a
    // restart, and it must already have its state by then.
    expect(events).toEqual(['init:on', 'init:off', 'start:on'])
  })

  it('disposes in reverse of registration', async () => {
    // A module built on another must go down first.
    const events: string[] = []
    const r = new ModuleRegistry()
    r.register(mod('first', { dispose: () => void events.push('first') }))
    r.register(mod('second', { dispose: () => void events.push('second') }))
    await r.disposeAll()
    expect(events).toEqual(['second', 'first'])
  })

  it('runs a ctx.onDispose hook, in reverse, after the modules', async () => {
    const events: string[] = []
    const r = new ModuleRegistry()
    r.register(mod('a', { init: (ctx) => ctx.onDispose(() => void events.push('hook-a')) }))
    r.register(mod('b', { dispose: () => void events.push('mod-b') }))
    await r.initAll()
    await r.disposeAll()
    expect(events).toEqual(['mod-b', 'hook-a'])
  })

  it('keeps going when one module fails to dispose', async () => {
    // One bad plugin must not strand every process the session started.
    const events: string[] = []
    const r = new ModuleRegistry()
    r.register(mod('good', { dispose: () => void events.push('good') }))
    r.register(
      mod('bad', {
        dispose: () => {
          throw new Error('refused to close')
        },
      }),
    )
    const failures = await r.disposeAll()
    expect(events).toEqual(['good'])
    expect(failures).toEqual(['bad: refused to close'])
  })

  it('is safe to dispose twice', async () => {
    // An explicit stop followed by dispose is a real sequence.
    const spy = vi.fn()
    const r = new ModuleRegistry()
    r.register(mod('a', { dispose: spy }))
    await r.disposeAll()
    await r.disposeAll()
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('collects what modules logged', async () => {
    const r = new ModuleRegistry()
    r.register(mod('a', { init: (ctx) => ctx.log('info', 'hello') }))
    await r.initAll()
    expect(r.log()).toEqual(['info: hello'])
  })

  it('gives the module a ctx that works with no caller-supplied one', async () => {
    const r = new ModuleRegistry()
    r.register(mod('a', { init: (ctx) => ctx.log('debug', 'x') }))
    await r.initAll()
    expect(r.log()).toHaveLength(1)
  })
})

describe('ownership', () => {
  it('answers which module owns a tool, a pipeline, a section and a surface', () => {
    const r = new ModuleRegistry()
    r.register(
      mod('shell', {
        owns: {
          tools: ['shell::exec'],
          pipelines: ['toolApproval'],
          promptSections: ['shell'],
          ui: ['panel.shell'],
        },
      }),
    )
    expect(r.ownerOfTool('shell::exec')).toBe('shell')
    expect(r.ownerOfPipeline('toolApproval')).toBe('shell')
    expect(r.ownerOfPromptSection('shell')).toBe('shell')
    expect(r.ownerOfUi('panel.shell')).toBe('shell')
  })

  it('answers undefined for something nobody claimed', () => {
    // Absence is NOT disabled: the caller must treat an unclaimed tool as
    // available, or every built-in would disappear the moment the module system
    // existed but claimed nothing.
    const r = new ModuleRegistry()
    r.register(mod('shell', { owns: { tools: ['shell::exec'] } }))
    expect(r.ownerOfTool('fs::read')).toBeUndefined()
    expect(r.ownerOfPipeline('toolApproval')).toBeUndefined()
  })

  it('reports ownership in the list, and omits it when nothing is claimed', () => {
    const r = new ModuleRegistry()
    r.register(mod('shell', { owns: { tools: ['shell::exec'] } }))
    r.register(mod('plain'))
    const rows = r.list()
    expect(rows[0]?.owns).toEqual({ tools: ['shell::exec'] })
    // An empty object would draw as a row with nothing behind it.
    expect(rows[1]?.owns).toBeUndefined()
  })

  it('follows the switch — ownership is a declaration, not a registration', () => {
    const r = new ModuleRegistry()
    r.register(mod('shell', { owns: { tools: ['shell::exec'] } }))
    r.setEnabled('shell', false)
    // The owner is still reported; the CALLER consults `isEnabled` too. Merging
    // the two here would make "who owns this?" unknowable for a disabled module.
    expect(r.ownerOfTool('shell::exec')).toBe('shell')
    expect(r.isEnabled('shell')).toBe(false)
  })
})

describe('unregistering a module', () => {
  it('removes an optional module', () => {
    const r = new ModuleRegistry()
    r.register(mod('compaction'))
    expect(r.unregister('compaction')).toEqual({ ok: true })
    expect(r.has('compaction')).toBe(false)
  })

  it('refuses a required module', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm', { required: true }))
    const res = r.unregister('llm')
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/required/)
    expect(r.has('llm')).toBe(true)
  })

  it('refuses while an enabled module still needs it', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    r.register(mod('compaction', { needs: ['llm'] }))
    const res = r.unregister('llm')
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/needed by compaction/)
  })

  it('allows it once the dependent is off', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    r.register(mod('compaction', { needs: ['llm'] }))
    r.setEnabled('compaction', false)
    expect(r.unregister('llm')).toEqual({ ok: true })
  })

  it('refuses something that is not there, rather than pretending', () => {
    const r = new ModuleRegistry()
    const res = r.unregister('ghost')
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/no such module/)
  })

  it('does NOT dispose — the caller owns the lifecycle it started', async () => {
    const dispose = vi.fn()
    const r = new ModuleRegistry()
    r.register(mod('compaction', { dispose }))
    r.unregister('compaction')
    await r.disposeAll()
    expect(dispose).not.toHaveBeenCalled()
  })
})
