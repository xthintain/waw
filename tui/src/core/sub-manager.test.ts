/**
 * The sub-manager contract.
 *
 * Two things are being pinned here, and they pull in opposite directions:
 * a sub-manager must REFUSE what would break its group, and must NOT grow into a
 * facade that re-exports its members. The second has no single test — it is
 * enforced by the interface having nowhere to put such a method — but the first
 * is worth checking thoroughly, because a group whose members can be pulled apart
 * is not a group.
 */
import { describe, expect, it } from 'vitest'
import { SUB_MANAGERS, createSubManager } from './sub-manager.js'
import { ModuleRegistry } from './registry.js'
import type { Module } from './module.js'

const mod = (id: string, required = false, needs?: string[]): Module<string> => ({
  meta: { id, required, summary: `the ${id} module`, ...(needs ? { needs } : {}) },
  api: id,
})

/** The conversation group, as the composition would have registered it. */
function conversationRegistry(): ModuleRegistry {
  const r = new ModuleRegistry()
  r.register(mod('llm', true))
  r.register(mod('compaction', false, ['llm']))
  r.register(mod('markdown'))
  r.register(mod('unrelated'))
  return r
}

const conv = (r: ModuleRegistry) =>
  createSubManager({
    ...SUB_MANAGERS.conversation,
    members: [...SUB_MANAGERS.conversation.members],
    registry: r,
  })

describe('construction', () => {
  it('reports its members', () => {
    const s = conv(conversationRegistry())
    expect(s.members).toEqual(['llm', 'compaction', 'markdown'])
    expect(s.id).toBe('conversation')
  })

  it('refuses to name a module that is not registered', () => {
    // A group that is partly fictional would show up in `/modules` as a set that
    // does not exist, and nothing would say which entry was the lie.
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    expect(() =>
      createSubManager({ id: 'x', summary: 'x', members: ['llm', 'ghost'], registry: r }),
    ).toThrow(/not registered: ghost/)
  })
})

describe('status', () => {
  it('reports each member with its flags', () => {
    const s = conv(conversationRegistry())
    expect(s.status()).toEqual([
      { id: 'llm', enabled: true, required: true },
      { id: 'compaction', enabled: true, required: false },
      { id: 'markdown', enabled: true, required: false },
    ])
  })

  it('follows the registry rather than caching', () => {
    // The panel reads this live; a cached copy would show a state the program is
    // not in.
    const r = conversationRegistry()
    const s = conv(r)
    r.setEnabled('markdown', false)
    expect(s.status().find((m) => m.id === 'markdown')?.enabled).toBe(false)
  })

  it('does NOT report modules outside the group', () => {
    const s = conv(conversationRegistry())
    expect(s.status().map((m) => m.id)).not.toContain('unrelated')
  })
})

describe('switching a member', () => {
  it('turns one off', () => {
    const r = conversationRegistry()
    const s = conv(r)
    expect(s.setEnabled('compaction', false)).toEqual({ ok: true })
    expect(r.isEnabled('compaction')).toBe(false)
  })

  it('turns one back on', () => {
    const r = conversationRegistry()
    const s = conv(r)
    s.setEnabled('compaction', false)
    expect(s.setEnabled('compaction', true)).toEqual({ ok: true })
    expect(r.isEnabled('compaction')).toBe(true)
  })

  it('refuses a module that belongs to someone else', () => {
    // Checked here rather than left to the registry: the registry would say "no
    // such module" for one that plainly exists, and the caller needs to know
    // which of the two it is.
    const s = conv(conversationRegistry())
    const res = s.setEnabled('unrelated', false)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/not part of conversation/)
  })

  it('refuses to disable a required member', () => {
    const r = conversationRegistry()
    const s = conv(r)
    expect(s.setEnabled('llm', false).ok).toBe(false)
  })

  it('passes through the registry’s refusal for a needed dependency', () => {
    // compaction needs llm, so llm cannot go while compaction is on — and the
    // reason must name the dependent, not just say no.
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    r.register(mod('compaction', false, ['llm']))
    const s = createSubManager({
      id: 'c',
      summary: 'c',
      members: ['llm', 'compaction'],
      registry: r,
    })
    const res = s.setEnabled('llm', false)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/compaction/)
  })

  it('allows disabling a member once nothing needs it', () => {
    const r = new ModuleRegistry()
    r.register(mod('llm'))
    r.register(mod('compaction', false, ['llm']))
    const s = createSubManager({
      id: 'c',
      summary: 'c',
      members: ['llm', 'compaction'],
      registry: r,
    })
    s.setEnabled('compaction', false)
    expect(s.setEnabled('llm', false)).toEqual({ ok: true })
  })

  it('refuses an unknown member id', () => {
    const s = conv(conversationRegistry())
    const res = s.setEnabled('ghost', false)
    expect(res.ok).toBe(false)
    expect(res.reason).toMatch(/not part of/)
  })
})

describe('the shipped groupings', () => {
  it('names only modules the built-ins actually register', () => {
    // The grouping is a claim about the program; a member the program does not
    // have would make the claim false.
    const r = new ModuleRegistry()
    for (const id of [
      'llm',
      'runner',
      'tools',
      'compaction',
      'hitl',
      'shell',
      'prompt',
      'session',
      'markdown',
      'extern',
    ]) {
      r.register(mod(id))
    }
    for (const spec of Object.values(SUB_MANAGERS)) {
      expect(() =>
        createSubManager({ ...spec, members: [...spec.members], registry: r }),
      ).not.toThrow()
    }
  })

  it('groups by SHARED STATE, not by folder', () => {
    // The test for membership: do these modules read or rewrite the same thing?
    // conversation shares the message array; tools shares the registry.
    expect(SUB_MANAGERS.conversation.members).toContain('compaction')
    expect(SUB_MANAGERS.conversation.members).toContain('llm')
    expect(SUB_MANAGERS.tools.members).toContain('tools')
  })
})
