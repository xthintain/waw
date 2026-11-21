import { describe, expect, it } from 'vitest'
import {
  acceleratorFromEvent,
  isValidAccelerator,
  resolveKeys,
  sanitizeKeybindings,
  withoutKeybinding,
} from './keybindings'

function key(init: Partial<Parameters<typeof acceleratorFromEvent>[0]> & { key: string }) {
  return acceleratorFromEvent({
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...init,
  })
}

describe('acceleratorFromEvent', () => {
  it('orders modifiers and uppercases letters', () => {
    expect(key({ key: 'k', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+K')
    expect(key({ key: 'ArrowUp', altKey: true })).toBe('Alt+ArrowUp')
  })

  it('names the keys that cannot be written literally', () => {
    expect(key({ key: '+', ctrlKey: true, shiftKey: true })).toBe('Ctrl+Shift+Plus')
    expect(key({ key: '=', ctrlKey: true })).toBe('Ctrl+Equal')
  })

  it('waits for a real key and refuses bare letters', () => {
    expect(key({ key: 'Control', ctrlKey: true })).toBeNull()
    expect(key({ key: 'a' })).toBeNull()
    // Escape and function keys are self-contained and may stay bare.
    expect(key({ key: 'Escape' })).toBe('Escape')
    expect(key({ key: 'F5' })).toBe('F5')
  })
})

describe('isValidAccelerator', () => {
  it('accepts stored forms the dispatcher can match', () => {
    expect(isValidAccelerator('Ctrl+K')).toBe(true)
    expect(isValidAccelerator('Ctrl+Shift+Plus')).toBe(true)
    expect(isValidAccelerator('Escape')).toBe(true)
    expect(isValidAccelerator('F12')).toBe(true)
  })

  it('rejects strings that would never fire', () => {
    expect(isValidAccelerator('K')).toBe(false)
    expect(isValidAccelerator('Ctrl')).toBe(false)
    expect(isValidAccelerator('Ctrl+Ctrl+K')).toBe(false)
    expect(isValidAccelerator('Ctrl+K+L')).toBe(false)
    expect(isValidAccelerator('')).toBe(false)
  })
})

describe('sanitizeKeybindings', () => {
  it('keeps valid overrides and unbinds, drops garbage', () => {
    expect(
      sanitizeKeybindings({
        'settings.open': 'Ctrl+,',
        'view.zoom-in': null,
        'command.new-session': 'N',
        '': 'Ctrl+Q',
        bogus: 42,
      }),
    ).toEqual({ 'settings.open': 'Ctrl+,', 'view.zoom-in': null })
  })

  it('treats non-objects as no overrides', () => {
    expect(sanitizeKeybindings(null)).toEqual({})
    expect(sanitizeKeybindings(['Ctrl+K'])).toEqual({})
  })
})

describe('resolveKeys', () => {
  it('lets an override win, including an explicit unbind', () => {
    expect(resolveKeys('a', 'Ctrl+A', {})).toBe('Ctrl+A')
    expect(resolveKeys('a', 'Ctrl+A', { a: 'Ctrl+B' })).toBe('Ctrl+B')
    expect(resolveKeys('a', 'Ctrl+A', { a: null })).toBeNull()
  })

  it('removes an override without touching the rest', () => {
    const overrides = { a: 'Ctrl+B', c: null }
    expect(withoutKeybinding(overrides, 'a')).toEqual({ c: null })
    expect(overrides).toEqual({ a: 'Ctrl+B', c: null })
  })
})
