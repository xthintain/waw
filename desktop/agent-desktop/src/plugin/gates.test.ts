import { describe, expect, it } from 'vitest'
import { evaluateWhen, type UiWhen } from './gates'

const values = {
  on: true,
  off: false,
  empty: '',
  name: 'compact',
  count: 0,
}

describe('settings gates', () => {
  it('always passes when no condition is declared', () => {
    expect(evaluateWhen(undefined, values)).toBe(true)
  })

  it('treats a string as a truthy setting id', () => {
    expect(evaluateWhen('on', values)).toBe(true)
    expect(evaluateWhen('off', values)).toBe(false)
    expect(evaluateWhen('empty', values)).toBe(false)
    expect(evaluateWhen('count', values)).toBe(false)
    expect(evaluateWhen('missing', values)).toBe(false)
  })

  it('compares strictly with equals / notEquals', () => {
    expect(evaluateWhen({ setting: 'name', equals: 'compact' }, values)).toBe(true)
    expect(evaluateWhen({ setting: 'name', equals: 'wide' }, values)).toBe(false)
    expect(evaluateWhen({ setting: 'name', notEquals: 'wide' }, values)).toBe(true)
    expect(evaluateWhen({ setting: 'name', notEquals: 'compact' }, values)).toBe(false)
    expect(evaluateWhen({ setting: 'on', equals: 1 }, values)).toBe(false)
    // An explicit `equals: undefined` matches a setting that was never written.
    expect(evaluateWhen({ setting: 'missing', equals: undefined }, values)).toBe(true)
  })

  it('accepts one of several values', () => {
    expect(evaluateWhen({ setting: 'name', oneOf: ['wide', 'compact'] }, values)).toBe(true)
    expect(evaluateWhen({ setting: 'name', oneOf: ['wide'] }, values)).toBe(false)
  })

  it('can require falsy explicitly, and combines criteria with AND', () => {
    expect(evaluateWhen({ setting: 'off', truthy: false }, values)).toBe(true)
    expect(evaluateWhen({ setting: 'on', truthy: false }, values)).toBe(false)
    expect(evaluateWhen({ setting: 'name', equals: 'compact', truthy: true }, values)).toBe(true)
    expect(evaluateWhen({ setting: 'name', equals: 'compact', truthy: false }, values)).toBe(false)
  })

  it('refuses malformed conditions instead of throwing', () => {
    expect(evaluateWhen(null as unknown as UiWhen, values)).toBe(false)
    expect(evaluateWhen(42 as unknown as UiWhen, values)).toBe(false)
    expect(evaluateWhen({ setting: 'name', oneOf: 'compact' } as unknown as UiWhen, values)).toBe(
      false,
    )
    expect(evaluateWhen({ setting: '' } as UiWhen, values)).toBe(false)
  })
})
