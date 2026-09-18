/**
 * The `/modules` panel's sorting, which is the part worth testing.
 *
 * The rendering is Ink's problem; the DECISION about which module goes in which
 * group is this module's, and it has one case that matters: a group claiming a
 * module that is not in the set. Drawing a blank row for it would hide the
 * failure, and drawing it under the wrong group would be worse.
 */
import { describe, expect, it } from 'vitest'
import { groupModules, looseModules } from './ModulesPanel.js'
import type { ModuleStatus } from '../core/registry.js'

const m = (id: string, enabled = true, required = false): ModuleStatus => ({
  id,
  enabled,
  required,
  summary: `the ${id} module`,
  needs: [],
})

const GROUPS = [
  { id: 'conversation', summary: 'the context', members: ['llm', 'compaction'] },
  { id: 'tools', summary: 'the tool path', members: ['tools'] },
]

describe('groupModules', () => {
  it('places each member under its group', () => {
    const g = groupModules([m('llm'), m('compaction'), m('tools')], GROUPS)
    expect(g.map((x) => x.id)).toEqual(['conversation', 'tools'])
    expect(g[0]?.members.map((x) => x.id)).toEqual(['llm', 'compaction'])
    expect(g[1]?.members.map((x) => x.id)).toEqual(['tools'])
  })

  it('keeps the group’s declared member ORDER, not the registry’s', () => {
    // The order is the group's own statement about how its members relate.
    const g = groupModules([m('compaction'), m('llm')], GROUPS)
    expect(g[0]?.members.map((x) => x.id)).toEqual(['llm', 'compaction'])
  })

  it('SKIPS a group whose members are not in the set', () => {
    // A group naming a module that is not registered is a claim that failed.
    // Drawing an empty heading would show a group that does not exist.
    const g = groupModules([m('unrelated')], GROUPS)
    expect(g).toEqual([])
  })

  it('drops only the missing member, keeping the rest of the group', () => {
    const g = groupModules([m('llm')], GROUPS)
    expect(g).toHaveLength(1)
    expect(g[0]?.members.map((x) => x.id)).toEqual(['llm'])
  })

  it('is empty when there are no groups', () => {
    expect(groupModules([m('llm')], [])).toEqual([])
  })
})

describe('looseModules', () => {
  it('returns what no group claims', () => {
    const mods = [m('llm'), m('runner'), m('compaction')]
    expect(looseModules(mods, GROUPS).map((x) => x.id)).toEqual(['runner'])
  })

  it('keeps registration order', () => {
    // The registry's order is the order things were built in, which is the only
    // meaningful order for modules that share nothing.
    const mods = [m('a'), m('llm'), m('b'), m('tools')]
    expect(looseModules(mods, GROUPS).map((x) => x.id)).toEqual(['a', 'b'])
  })

  it('returns everything when there are no groups', () => {
    const mods = [m('llm'), m('runner')]
    expect(looseModules(mods, []).map((x) => x.id)).toEqual(['llm', 'runner'])
  })
})
