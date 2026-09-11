import { describe, expect, it } from 'vitest'
import { keyToActions } from '../src/input/keys.js'
import type { KeyEvent } from '../src/input/keys.js'
import { initialState } from '../src/ui-state/reducer.js'
import { PLUGIN_REGISTRY_UI } from '../src/plugin/model.js'

const ev = (p: Partial<KeyEvent>): KeyEvent => ({
  input: '',
  text: '',
  return: false,
  escape: false,
  backspace: false,
  tab: false,
  delete: false,
  leftArrow: false,
  rightArrow: false,
  upArrow: false,
  downArrow: false,
  ctrl: false,
  shift: false,
  meta: false,
  ...p,
})

describe('keyToActions — routing', () => {
  it('a printable char becomes inputChar', () => {
    expect(keyToActions(ev({ input: 'a' }), initialState())).toEqual([
      { type: 'inputChar', ch: 'a' },
    ])
  })

  it('enter submits in plain mode', () => {
    expect(keyToActions(ev({ return: true }), initialState())).toEqual([{ type: 'submit' }])
  })

  it('ctrl+l toggles layout mode', () => {
    expect(keyToActions(ev({ ctrl: true, text: 'l' }), initialState())).toEqual([
      { type: 'layoutMode', on: true },
    ])
  })

  it('ctrl+shift+l also toggles layout mode (shift not gated)', () => {
    // Ink may report the letter as 'L' (real shift) or 'l' (collapsed control
    // code); both must toggle, regardless of the shift flag.
    expect(keyToActions(ev({ ctrl: true, shift: true, text: 'L' }), initialState())).toEqual([
      { type: 'layoutMode', on: true },
    ])
    expect(keyToActions(ev({ ctrl: true, shift: true, text: 'l' }), initialState())).toEqual([
      { type: 'layoutMode', on: true },
    ])
  })

  it('ctrl+m focuses the menu bar; ctrl+m again closes it', () => {
    let s = initialState()
    expect(keyToActions(ev({ ctrl: true, text: 'm' }), s)).toEqual([{ type: 'menuNav', dir: 1 }])
    s = { ...s, menu: { active: 0, open: false, cursor: 0 } }
    expect(keyToActions(ev({ ctrl: true, text: 'm' }), s)).toEqual([{ type: 'closeMenu' }])
  })
})

describe('keyToActions — palette mode', () => {
  const palState = {
    ...initialState(),
    input: '/ne',
    cursor: 3,
    palette: { kind: '/' as const, cursor: 0 },
  }
  it('up/down navigate the palette', () => {
    expect(keyToActions(ev({ downArrow: true }), palState)).toEqual([
      { type: 'paletteMove', dir: 1 },
    ])
    expect(keyToActions(ev({ upArrow: true }), palState)).toEqual([
      { type: 'paletteMove', dir: -1 },
    ])
  })
  it('enter picks, esc closes', () => {
    expect(keyToActions(ev({ return: true }), palState)).toEqual([{ type: 'paletteEnter' }])
    expect(keyToActions(ev({ escape: true }), palState)).toEqual([{ type: 'closePalette' }])
  })
  it('typing still edits the filter', () => {
    expect(keyToActions(ev({ input: 'w' }), palState)).toEqual([{ type: 'inputChar', ch: 'w' }])
  })
})

describe('keyToActions — layout mode', () => {
  const lay = { ...initialState(), layoutMode: true, layoutFocus: 0, layoutGrabbing: false }
  it('arrow moves focus, enter grabs, enter again releases', () => {
    expect(keyToActions(ev({ rightArrow: true }), lay)).toEqual([{ type: 'layoutFocus', dir: 1 }])
    expect(keyToActions(ev({ return: true }), lay)).toEqual([{ type: 'layoutGrab' }])
    expect(keyToActions(ev({ return: true }), { ...lay, layoutGrabbing: true })).toEqual([
      { type: 'layoutRelease' },
    ])
  })
  it('while grabbing, arrows move the chip', () => {
    const grab = { ...lay, layoutGrabbing: true }
    expect(keyToActions(ev({ rightArrow: true }), grab)).toEqual([
      { type: 'moveChip', id: 'model', dir: 1 },
    ])
  })
  it('esc exits layout mode (when not grabbing)', () => {
    expect(keyToActions(ev({ escape: true }), lay)).toEqual([{ type: 'layoutMode', on: false }])
  })
})

describe('keyToActions — overlay mode', () => {
  const pluginOv = { ...initialState(), overlay: 'defect.scan' }
  const regOv = { ...initialState(), overlay: PLUGIN_REGISTRY_UI }

  it('esc closes a plugin overlay', () => {
    expect(keyToActions(ev({ escape: true }), pluginOv)).toEqual([
      { type: 'pluginClose', uiId: 'defect.scan' },
    ])
  })

  it('a plugin overlay routes no other keys (it owns the frame)', () => {
    expect(keyToActions(ev({ upArrow: true }), pluginOv)).toEqual([])
    expect(keyToActions(ev({ input: 'a' }), pluginOv)).toEqual([])
  })

  it('the registry overlay navigates with up/down and opens with enter', () => {
    expect(keyToActions(ev({ upArrow: true }), regOv)).toEqual([{ type: 'registryMove', dir: -1 }])
    expect(keyToActions(ev({ downArrow: true }), regOv)).toEqual([{ type: 'registryMove', dir: 1 }])
    expect(keyToActions(ev({ return: true }), regOv)).toEqual([{ type: 'registryEnter' }])
  })

  it('esc also closes the registry overlay', () => {
    expect(keyToActions(ev({ escape: true }), regOv)).toEqual([
      { type: 'pluginClose', uiId: PLUGIN_REGISTRY_UI },
    ])
  })

  it('overlay mode takes precedence over plain input routing', () => {
    expect(keyToActions(ev({ return: true }), pluginOv)).toEqual([])
    expect(keyToActions(ev({ ctrl: true, text: 'l' }), pluginOv)).toEqual([])
  })
})
