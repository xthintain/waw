/**
 * The chain contract: identity when empty, order when not, and a stable
 * position expressed as an anchor id.
 *
 * The FIRST test here is the one the whole migration depends on — an empty chain
 * must be indistinguishable from the hard-coded function it replaced. If that
 * test ever fails, replacing `itemBlock` with a chain will change behaviour.
 */
import { describe, expect, it } from 'vitest'
import { createChain } from './chain.js'
import type { Stage } from './chain.js'

/** Mark a value on the way through, so order is visible in the result. */
const mark =
  (tag: string): Stage<string, string> =>
  (input, next) =>
    `${next(input)}${tag}`

describe('an empty chain is the function it wraps', () => {
  it('passes the input through untouched', () => {
    const chain = createChain<string, string>((s) => s.toUpperCase())
    expect(chain.run('hello')).toBe('HELLO')
  })

  it('reports no stages', () => {
    const chain = createChain<string, string>((s) => s)
    expect(chain.ids()).toEqual([])
    expect(chain.has('anything')).toBe(false)
  })

  it('is the identity when the terminal is', () => {
    // The exact property the runner relies on: swapping a hard-coded call for a
    // chain must not change what a session with no plugins does.
    const chain = createChain<string, string>((s) => s)
    expect(chain.run('unchanged')).toBe('unchanged')
  })
})

describe('stages run in order', () => {
  it('appends at the end by default', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    chain.insert({ id: 'b', stage: mark('b') })
    // Each stage appends AFTER the rest has run, so the LAST inserted is applied
    // FIRST (it is outermost) — the order the ids list is registration order.
    expect(chain.run('x')).toBe('xba')
    expect(chain.ids()).toEqual(['a', 'b'])
  })

  it('lets a stage see and rewrite what the rest produced', () => {
    const chain = createChain<string, string>((s) => s.toUpperCase())
    chain.insert({ id: 'wrap', stage: (input, next) => `[${next(input)}]` })
    expect(chain.run('hi')).toBe('[HI]')
  })

  it('lets a stage replace the input the rest sees', () => {
    const chain = createChain<string, string>((s) => s.toUpperCase())
    chain.insert({ id: 'swap', stage: (_input, next) => next('replaced') })
    expect(chain.run('ignored')).toBe('REPLACED')
  })

  it('lets a stage discard the result entirely', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'drop', stage: () => '' })
    expect(chain.run('gone')).toBe('')
  })
})

describe('position is an anchor id, not an index', () => {
  it('inserts before the named stage', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    chain.insert({ id: 'c', stage: mark('c') })
    chain.insert({ id: 'b', stage: mark('b') }, 'c')
    expect(chain.ids()).toEqual(['a', 'b', 'c'])
  })

  it('inserts at the very front when anchored on the first stage', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'b', stage: mark('b') })
    chain.insert({ id: 'a', stage: mark('a') }, 'b')
    expect(chain.ids()).toEqual(['a', 'b'])
    expect(chain.run('x')).toBe('xba')
  })

  it('refuses an unknown anchor rather than appending silently', () => {
    // Silently appending would put the stage somewhere the caller did not ask
    // for, and they would have no way to tell — the failure has to be loud.
    const chain = createChain<string, string>((s) => s)
    expect(() => chain.insert({ id: 'x', stage: mark('x') }, 'nope')).toThrow(/anchor not found/)
    expect(chain.ids()).toEqual([])
  })

  it('keeps a later insert stable when something is inserted ahead of it', () => {
    // The reason ids exist: with indices, inserting 'z' at 0 would move 'c'.
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    chain.insert({ id: 'c', stage: mark('c') })
    chain.insert({ id: 'z', stage: mark('z') }, 'a')
    chain.insert({ id: 'b', stage: mark('b') }, 'c')
    expect(chain.ids()).toEqual(['z', 'a', 'b', 'c'])
  })
})

describe('removal and duplicates', () => {
  it('removes by id and says whether it was there', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    expect(chain.remove('a')).toBe(true)
    expect(chain.remove('a')).toBe(false)
    expect(chain.ids()).toEqual([])
  })

  it('returns to the identity once everything is removed', () => {
    // A plugin unloaded must leave the chain exactly as it found it.
    const chain = createChain<string, string>((s) => s.toUpperCase())
    chain.insert({ id: 'a', stage: mark('a') })
    chain.remove('a')
    expect(chain.run('back')).toBe('BACK')
  })

  it('refuses a duplicate id instead of shadowing one of them', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    expect(() => chain.insert({ id: 'a', stage: mark('a') })).toThrow(/already present/)
    expect(chain.ids()).toEqual(['a'])
  })

  it('has() answers for insertion decisions', () => {
    const chain = createChain<string, string>((s) => s)
    chain.insert({ id: 'a', stage: mark('a') })
    expect(chain.has('a')).toBe(true)
    expect(chain.has('b')).toBe(false)
  })
})

describe('a stage inserted mid-flight takes effect immediately', () => {
  it('is picked up on the next run', () => {
    // A plugin toggled from the UI must not need a rebuild — the chain is read
    // per call for exactly this.
    const chain = createChain<string, string>((s) => s)
    expect(chain.run('x')).toBe('x')
    chain.insert({ id: 'late', stage: mark('!') })
    expect(chain.run('x')).toBe('x!')
  })
})
