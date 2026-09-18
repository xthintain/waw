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
