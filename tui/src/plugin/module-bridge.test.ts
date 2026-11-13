/**
 * The bridge contract: what a plugin can install into a pipeline, what is
 * refused, and — the part that decides whether this is usable — that a refusal
 * is VISIBLE rather than silent.
 */
import { describe, expect, it, vi } from 'vitest'
import { PluginModuleBridge } from './module-bridge.js'
import { ModuleRegistry } from '../core/registry.js'
import { createChain } from '../core/chain.js'
import type { AnyChain } from './module-bridge.js'
import type { Chain } from '../core/chain.js'
import type { Module } from '../core/module.js'
import type { StageSpec } from './module-handle.js'

function registryWith(ids: string[]): ModuleRegistry {
  const r = new ModuleRegistry()
  for (const id of ids) {
    const m: Module<string> = {
      meta: { id, required: false, summary: `the ${id} module` },
      api: id,
    }
    r.register(m)
  }
  return r
}

/**
 * A chain of strings, with a terminal that returns input unchanged so a stage's
 * effect is the only thing visible.
 */
function stringChain(): Chain<string, string> {
  return createChain<string, string>((s) => s)
}

function bridge(chains: Record<string, AnyChain | undefined>, r?: ModuleRegistry) {
  return new PluginModuleBridge({
    registry: r ?? registryWith(['llm']),
    chains: () => chains,
  })
}

/** A stage that upper-cases what the rest of the chain produced. */
const shouter: StageSpec<string, string> = {
  id: 'shout',
  stage: (input, next) => next(input).toUpperCase(),
}

describe('reading the module set', () => {
  it('lists the modules with their flags', () => {
    const r = registryWith(['llm'])
    r.register({ meta: { id: 'compaction', required: true, summary: 'compacts' }, api: null })
    const handle = bridge({}, r).handle('p')
    expect(handle.modules()).toEqual([
      { id: 'llm', required: false, enabled: true, summary: 'the llm module' },
      { id: 'compaction', required: true, enabled: true, summary: 'compacts' },
    ])
  })

  it('answers whether a module is on', () => {
    const r = registryWith(['llm', 'compaction'])
    r.setEnabled('compaction', false)
    const handle = bridge({}, r).handle('p')
    expect(handle.isEnabled('llm')).toBe(true)
    expect(handle.isEnabled('compaction')).toBe(false)
    expect(handle.isEnabled('nope')).toBe(false)
  })

  it('hands out a module’s api, and says so when there is none', () => {
    const r = registryWith(['llm'])
    const handle = bridge({}, r).handle('p')
    expect(handle.get<string>('llm')).toBe('llm')
    expect(handle.get('nope')).toBeUndefined()
  })

  it('keeps resolving the api after the module is switched off', () => {
    // `get` answers "what is it", `isEnabled` answers "may I act on it". A
    // consumer that needs both must be able to ask both — collapsing them made
    // the plan module read a disabled spec module's rows.
    const r = registryWith(['llm'])
    const handle = bridge({}, r).handle('p')
    r.setEnabled('llm', false)
    expect(handle.isEnabled('llm')).toBe(false)
    expect(handle.get('llm')).toBe('llm')
  })
})

describe('inserting a stage', () => {
  it('puts the stage in the chain and reports success', () => {
    const chain = stringChain()
    const handle = bridge({ itemToBlock: chain }).handle('p')
    expect(handle.insertStage('itemToBlock', shouter)).toEqual({ ok: true })
    expect(chain.run('hi')).toBe('HI')
  })

  it('honours an anchor', () => {
    const chain = stringChain()
    chain.insert({ id: 'base', stage: (i: string, next: (s: string) => string) => `${next(i)}!` })
    const handle = bridge({ c: chain }).handle('p')
    handle.insertStage('c', { ...shouter, id: 'before', at: 'base' })
    expect(chain.ids()).toEqual(['before', 'base'])
  })

  it('refuses an unknown pipeline instead of doing nothing', () => {
    // Silently ignoring would leave the plugin author certain they were in the
    // pipeline, with nothing to explain why their stage never ran.
    const handle = bridge({}).handle('p')
    const res = handle.insertStage('nope', shouter)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/no such pipeline/)
  })

  it('refuses a duplicate stage id', () => {
    const chain = stringChain()
    const handle = bridge({ c: chain }).handle('p')
    handle.insertStage('c', shouter)
    const res = handle.insertStage('c', shouter)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/already present/)
  })

  it('refuses an unknown anchor, passing on the chain’s reason', () => {
    const chain = stringChain()
    const handle = bridge({ c: chain }).handle('p')
    const res = handle.insertStage('c', { ...shouter, id: 'x', at: 'ghost' })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/anchor not found/)
  })

  it('records every refusal so it can be shown', () => {
    const onRefusal = vi.fn()
    const b = new PluginModuleBridge({ registry: registryWith([]), chains: () => ({}), onRefusal })
    b.handle('p').insertStage('nope', shouter)
    expect(b.refusalLog()).toEqual([
      { plugin: 'p', pipeline: 'nope', stageId: 'shout', reason: 'no such pipeline: nope' },
    ])
    expect(onRefusal).toHaveBeenCalledTimes(1)
  })
})

describe('removing a stage', () => {
  it('takes out what this plugin inserted', () => {
    const chain = stringChain()
    const handle = bridge({ c: chain }).handle('p')
    handle.insertStage('c', shouter)
    expect(handle.removeStage('c', 'shout')).toEqual({ ok: true })
    expect(chain.run('hi')).toBe('hi')
  })

  it('refuses to remove a stage another plugin owns', () => {
    // One plugin must not be able to unhook another.
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('first').insertStage('c', shouter)
    const res = b.handle('second').removeStage('c', 'shout')
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/was not inserted by second/)
    expect(chain.has('shout')).toBe(true)
  })

  it('refuses to remove something that is not there', () => {
    const chain = stringChain()
    const handle = bridge({ c: chain }).handle('p')
    expect(handle.removeStage('c', 'ghost').ok).toBe(false)
  })

  it('reports the stages in a pipeline, in order', () => {
    const chain = stringChain()
    const handle = bridge({ c: chain }).handle('p')
    handle.insertStage('c', { ...shouter, id: 'a' })
    handle.insertStage('c', { ...shouter, id: 'b' })
    expect(handle.stages('c')).toEqual(['a', 'b'])
  })

  it('reports an empty list for an unknown pipeline rather than throwing', () => {
    expect(bridge({}).handle('p').stages('nope')).toEqual([])
  })
})

describe('unloading a plugin', () => {
  it('removes everything it inserted', () => {
    // A plugin that crashed before returning its teardown would otherwise keep
    // its stage forever, and nothing could explain what it is doing there.
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('p').insertStage('c', { ...shouter, id: 'a' })
    b.handle('p').insertStage('c', { ...shouter, id: 'b' })
    expect(b.removeAllFor('p')).toBe(2)
    expect(chain.ids()).toEqual([])
  })

  it('leaves another plugin’s stages alone', () => {
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('mine').insertStage('c', { ...shouter, id: 'a' })
    b.handle('theirs').insertStage('c', { ...shouter, id: 'b' })
    b.removeAllFor('mine')
    expect(chain.ids()).toEqual(['b'])
  })

  it('is safe for a plugin that installed nothing', () => {
    const b = bridge({})
    expect(b.removeAllFor('ghost')).toBe(0)
  })

  it('remembers what a plugin installed', () => {
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('p').insertStage('c', shouter)
    expect(b.installedBy('p')).toEqual([{ pipeline: 'c', stageId: 'shout' }])
  })
})

describe('a stage that throws', () => {
  it('does not abort the run — the chain carries on as if it were absent', () => {
    // A panel someone installed must not be able to kill a turn. The guarded
    // stage reports the failure and continues with the input it was handed.
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('p').insertStage('c', {
      id: 'bad',
      stage: () => {
        throw new Error('boom')
      },
    })
    expect(chain.run('hi')).toBe('hi')
    expect(b.stageErrorLog()).toEqual([
      { plugin: 'p', pipeline: 'c', stageId: 'bad', error: 'boom' },
    ])
  })

  it('reports the failure to the host as well', () => {
    const onStageError = vi.fn()
    const chain = stringChain()
    const b = new PluginModuleBridge({
      registry: registryWith([]),
      chains: () => ({ c: chain }),
      onStageError,
    })
    b.handle('p').insertStage('c', {
      id: 'bad',
      stage: () => {
        throw 'not an Error'
      },
    })
    chain.run('x')
    expect(onStageError).toHaveBeenCalledWith({
      plugin: 'p',
      pipeline: 'c',
      stageId: 'bad',
      error: 'not an Error',
    })
  })

  it('keeps the other stages working', () => {
    const chain = stringChain()
    const b = bridge({ c: chain })
    b.handle('p').insertStage('c', {
      id: 'bad',
      stage: () => {
        throw new Error('boom')
      },
    })
    b.handle('p').insertStage('c', { ...shouter, id: 'good' })
    expect(chain.run('hi')).toBe('HI')
  })
})

describe('declaring a module', () => {
  it('registers it and shows it in the module list', () => {
    const r = registryWith(['llm'])
    const b = bridge({}, r)
    const res = b.handle('p').declare({ id: 'telemetry', summary: 'sends spans' })
    expect(res).toEqual({ ok: true })
    expect(b.handle('q').modules()).toContainEqual({
      id: 'telemetry',
      required: false,
      enabled: true,
      summary: 'sends spans',
    })
    expect(b.modulesDeclaredBy('p')).toEqual(['telemetry'])
  })

  it('forces required: false, so the user can always unload the plugin', () => {
    const r = registryWith([])
    const b = bridge({}, r)
    // `required` is not even on the declaration type; a JS plugin passing it
    // anyway must not be able to make itself unremovable. Passing through a
    // variable (not a literal) keeps the excess property out of the type check —
    // which is exactly the situation a plain `.mjs` plugin is in.
    const declaration = { id: 'sticky', summary: 'x', required: true }
    b.handle('p').declare(declaration)
    expect(r.list()[0]?.required).toBe(false)
    expect(r.unregister('sticky')).toEqual({ ok: true })
  })

  it('carries `owns`, `needs` and the api through', () => {
    const r = registryWith(['llm'])
    const b = bridge({}, r)
    const api = { ping: () => 'pong' }
    b.handle('p').declare({
      id: 'telemetry',
      summary: 'spans',
      needs: ['llm'],
      owns: { tools: ['telemetry::span'], promptSections: ['telemetry'] },
      api,
    })
    expect(r.ownerOfTool('telemetry::span')).toBe('telemetry')
    expect(r.ownerOfPromptSection('telemetry')).toBe('telemetry')
    expect(r.get<typeof api>('telemetry')).toBe(api)
    expect(r.validate()).toEqual([])
  })

  it('refuses a duplicate id and remembers the refusal', () => {
    const r = registryWith(['llm'])
    const b = bridge({}, r)
    const res = b.handle('p').declare({ id: 'llm', summary: 'second llm' })
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/already registered/)
    expect(b.refusalLog()).toEqual([
      {
        plugin: 'p',
        pipeline: 'modules',
        stageId: 'llm',
        reason: 'module already registered: llm',
      },
    ])
  })

  it('runs init/start through the registry like any other module', async () => {
    const r = registryWith([])
    const b = bridge({}, r)
    const calls: string[] = []
    b.handle('p').declare({
      id: 'telemetry',
      summary: 'spans',
      init: () => void calls.push('init'),
      start: () => void calls.push('start'),
    })
    await r.initAll()
    await r.startAll()
    expect(calls).toEqual(['init', 'start'])
  })
})

describe('unloading a plugin that declared modules', () => {
  it('unregisters them in reverse order and runs their teardown', () => {
    const r = registryWith([])
    const b = bridge({}, r)
    const order: string[] = []
    b.handle('p').declare({
      id: 'base',
      summary: 'base',
      dispose: () => void order.push('base'),
    })
    b.handle('p').declare({
      id: 'top',
      summary: 'top',
      needs: ['base'],
      dispose: () => void order.push('top'),
    })
    b.removeAllFor('p')
    // Reverse order matters: the registry refuses removing a module an enabled
    // module still needs, so `base` must go last.
    expect(order).toEqual(['top', 'base'])
    expect(r.has('base')).toBe(false)
    expect(r.has('top')).toBe(false)
    expect(b.modulesDeclaredBy('p')).toEqual([])
  })

  it('swallows a throwing teardown, so one plugin cannot strand the rest', () => {
    const r = registryWith([])
    const b = bridge({}, r)
    const other = vi.fn()
    b.handle('p').declare({
      id: 'bad',
      summary: 'bad',
      dispose: () => {
        throw new Error('teardown failed')
      },
    })
    b.handle('p').declare({ id: 'good', summary: 'good', dispose: other })
    expect(() => b.removeAllFor('p')).not.toThrow()
    expect(other).toHaveBeenCalledTimes(1)
  })

  it('leaves modules declared by another plugin alone', () => {
    const r = registryWith([])
    const b = bridge({}, r)
    b.handle('mine').declare({ id: 'mine-mod', summary: 'x' })
    b.handle('theirs').declare({ id: 'their-mod', summary: 'y' })
    b.removeAllFor('mine')
    expect(r.has('mine-mod')).toBe(false)
    expect(r.has('their-mod')).toBe(true)
  })
})
