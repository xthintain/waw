import { describe, expect, it } from 'vitest'
import { chunkToKeyEvents, keyToActions, toKeyEvent } from '../src/input/keys.js'
import type { KeyEvent } from '../src/input/keys.js'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { THINK_PAGE_LINES } from '../src/ui-state/model.js'
import { PLUGIN_HELP_UI, PLUGIN_REGISTRY_UI, SESSIONS_UI } from '../src/plugin/model.js'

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

/** An Ink `Key` with every flag off — the shape `toKeyEvent` consumes. */
const inkKey = (p: Partial<Record<string, boolean>> = {}) => ({
  return: false,
  escape: false,
  backspace: false,
  tab: false,
  delete: false,
  leftArrow: false,
  rightArrow: false,
  upArrow: false,
  downArrow: false,
  pageUp: false,
  pageDown: false,
  home: false,
  end: false,
  ctrl: false,
  shift: false,
  meta: false,
  // Ink 7's `Key` carries these too. `test/` sits outside the package tsconfig, so
  // omitting them only ever surfaced when the file was checked by hand.
  super: false,
  hyper: false,
  capsLock: false,
  numLock: false,
  ...p,
})

describe('keyToActions — quit outranks every mode', () => {
  const ctrlC = ev({ ctrl: true, text: 'c' })
  const quit = [{ type: 'quit' }]

  it('quits from plain input, and matches the uppercase form too', () => {
    expect(keyToActions(ctrlC, initialState())).toEqual(quit)
    expect(keyToActions(ev({ ctrl: true, text: 'C' }), initialState())).toEqual(quit)
  })

  it('quits from every surface that otherwise owns the keyboard', () => {
    const base = initialState()
    const modes: ReturnType<typeof initialState>[] = [
      { ...base, overlay: PLUGIN_REGISTRY_UI }, // fullscreen overlay
      { ...base, menu: { active: 0, open: true, cursor: 0 } }, // open submenu
      { ...base, menu: { active: 1, open: false, cursor: 0 } }, // menu bar focus
      { ...base, layoutMode: true }, // layout mode
      { ...base, palette: { kind: '/', cursor: 0 }, input: '/' }, // slash palette
      { ...base, thinkView: { index: 0, offset: 0, follow: false, focus: true } }, // pager
      { ...base, agentState: 'run' }, // mid-run
    ]
    for (const s of modes) expect(keyToActions(ctrlC, s)).toEqual(quit)
  })

  it('leaves an unrelated ctrl combo alone (no over-eager match)', () => {
    expect(keyToActions(ev({ ctrl: true, text: 'r' }), initialState())).toEqual([
      { type: 'cycleReasoning' },
    ])
  })
})

describe('keyToActions — thinking pager', () => {
  const withThinking = (over: Partial<ReturnType<typeof initialState>> = {}) => ({
    ...initialState(),
    blocks: [{ kind: 'thinking' as const, text: 'a\nb\nc', ms: 1200 }],
    ...over,
  })

  it('ctrl+e toggles the thinking window from plain input mode', () => {
    expect(keyToActions(ev({ ctrl: true, text: 'e' }), withThinking())).toEqual([
      { type: 'thinkToggle' },
    ])
  })

  it('page/jump keys drive the BODY while the pager is unfocused', () => {
    // These used to be swallowed by the thinking window even unfocused, which
    // left the stream with no page keys at all ("paging does nothing").
    const s = withThinking()
    expect(keyToActions(ev({ pageUp: true }), s)).toEqual([
      { type: 'scroll', delta: s.viewRows - 2 },
    ])
    expect(keyToActions(ev({ pageDown: true }), s)).toEqual([
      { type: 'scroll', delta: -(s.viewRows - 2) },
    ])
    expect(keyToActions(ev({ home: true }), s)).toEqual([{ type: 'scrollEdge', to: 'top' }])
    expect(keyToActions(ev({ end: true }), s)).toEqual([{ type: 'scrollEdge', to: 'bottom' }])
  })

  it('covers at least a line even in a tiny viewport', () => {
    const tiny = { ...withThinking(), viewRows: 2 }
    expect(keyToActions(ev({ pageUp: true }), tiny)).toEqual([{ type: 'scroll', delta: 1 }])
  })

  it('while focused the pager owns ↑↓/esc, but typing still reaches the prompt', () => {
    const s = withThinking({
      thinkView: { index: 0, focus: true, offset: 3, follow: false },
    })
    expect(keyToActions(ev({ upArrow: true }), s)).toEqual([{ type: 'thinkScroll', delta: -1 }])
    expect(keyToActions(ev({ downArrow: true }), s)).toEqual([{ type: 'thinkScroll', delta: 1 }])
    expect(keyToActions(ev({ escape: true }), s)).toEqual([{ type: 'thinkClose' }])
    // Printable input is NOT swallowed by the pager.
    expect(keyToActions(ev({ input: 'x' }), s)).toEqual([{ type: 'inputChar', ch: 'x' }])
  })

  it('ctrl+r cycles the reasoning effort from any plain mode', () => {
    expect(keyToActions(ev({ ctrl: true, text: 'r' }), initialState())).toEqual([
      { type: 'cycleReasoning' },
    ])
  })

  it('tab completes in the slash palette only (the module owns that key)', () => {
    const slash = { ...initialState(), palette: { kind: '/' as const, cursor: 0 }, input: '/rea' }
    expect(keyToActions(ev({ tab: true }), slash)).toEqual([{ type: 'paletteComplete' }])
    // The @ file palette has no completion binding yet.
    const at = { ...initialState(), palette: { kind: '@' as const, cursor: 0 }, input: '@llm' }
    expect(keyToActions(ev({ tab: true }), at)).toEqual([])
  })

  it('without focus ↑↓ still scroll the chat stream', () => {
    // ↑ looks back through the stream: the offset is counted up from the live
    // tail, so "older" is POSITIVE. (It used to be inverted, which made ↑ a
    // no-op at the tail — the "scrolling does nothing" bug.)
    expect(keyToActions(ev({ upArrow: true }), withThinking())).toEqual([
      { type: 'scroll', delta: 1 },
    ])
    expect(keyToActions(ev({ downArrow: true }), withThinking())).toEqual([
      { type: 'scroll', delta: -1 },
    ])
  })

  it('pages the body when the pager is not focused', () => {
    const s = { ...initialState(), viewRows: 12 }
    expect(keyToActions(ev({ pageUp: true }), s)).toEqual([{ type: 'scroll', delta: 10 }])
    expect(keyToActions(ev({ pageDown: true }), s)).toEqual([{ type: 'scroll', delta: -10 }])
    expect(keyToActions(ev({ home: true }), s)).toEqual([{ type: 'scrollEdge', to: 'top' }])
    expect(keyToActions(ev({ end: true }), s)).toEqual([{ type: 'scrollEdge', to: 'bottom' }])
  })

  it('keeps page keys on the pager while it is focused', () => {
    const focused = {
      ...initialState(),
      thinkView: { focus: true, index: 0, offset: 0, follow: true },
    }
    expect(keyToActions(ev({ pageUp: true }), focused as never)).toEqual([
      { type: 'thinkScroll', delta: -THINK_PAGE_LINES },
    ])
  })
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

  it('alt+m focuses the menu bar; alt+m again closes it', () => {
    // ctrl+m cannot be pressed: a terminal sends it as CR, which Ink reports as
    // Enter (`return: true`), so the menu bar needed a binding that survives a
    // real terminal.
    let s = initialState()
    expect(keyToActions(ev({ meta: true, input: 'm' }), s)).toEqual([{ type: 'menuNav', dir: 1 }])
    s = { ...s, menu: { active: 0, open: false, cursor: 0 } }
    expect(keyToActions(ev({ meta: true, input: 'm' }), s)).toEqual([{ type: 'closeMenu' }])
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

  it('the plugin-help pager scrolls with arrows and page keys', () => {
    const helpOv = { ...initialState(), overlay: PLUGIN_HELP_UI }
    expect(keyToActions(ev({ downArrow: true }), helpOv)).toEqual([
      { type: 'helpScroll', delta: 1 },
    ])
    expect(keyToActions(ev({ upArrow: true }), helpOv)).toEqual([{ type: 'helpScroll', delta: -1 }])
    expect(keyToActions(ev({ pageDown: true }), helpOv)[0]).toMatchObject({ type: 'helpScroll' })
    expect(keyToActions(ev({ escape: true }), helpOv)).toEqual([
      { type: 'pluginClose', uiId: PLUGIN_HELP_UI },
    ])
    // …and that closes the PAGE, not the registry it was opened from.
    expect(appReducer(helpOv, { type: 'pluginClose', uiId: PLUGIN_HELP_UI }).overlay).toBe(
      PLUGIN_REGISTRY_UI,
    )
  })

  it('overlay mode takes precedence over plain input routing', () => {
    expect(keyToActions(ev({ return: true }), pluginOv)).toEqual([])
    expect(keyToActions(ev({ ctrl: true, text: 'l' }), pluginOv)).toEqual([])
  })
})

describe('keyToActions — mouse wheel scrolls the transcript', () => {
  const modes = {
    plain: () => initialState(),
    menu: () =>
      appReducer(appReducer(initialState(), { type: 'menuNav', dir: 1 }), { type: 'menuOpen' }),
    palette: () => appReducer(initialState(), { type: 'inputChar', ch: '/' }),
    overlay: () => ({ ...initialState(), overlay: PLUGIN_REGISTRY_UI }),
  }

  it('wheel up shows OLDER content, wheel down returns towards the tail', () => {
    expect(keyToActions(ev({ wheel: -1 }), initialState())).toEqual([{ type: 'scroll', delta: 6 }])
    expect(keyToActions(ev({ wheel: 1 }), initialState())).toEqual([{ type: 'scroll', delta: -6 }])
  })

  it('scrolls the transcript in every mode WITHOUT a list of its own', () => {
    for (const [name, state] of Object.entries(modes)) {
      if (name === 'overlay') continue
      expect(keyToActions(ev({ wheel: -1 }), state()), `${name} · up`).toEqual([
        { type: 'scroll', delta: 6 },
      ])
      expect(keyToActions(ev({ wheel: 1 }), state()), `${name} · down`).toEqual([
        { type: 'scroll', delta: -6 },
      ])
    }
  })

  it('moves the row under the cursor in a fullscreen list', () => {
    // Scrolling the transcript HIDDEN BEHIND the overlay moved nothing the user
    // could see, and lost their place when the surface closed.
    expect(keyToActions(ev({ wheel: -1 }), modes.overlay())).toEqual([
      { type: 'registryMove', dir: -1 },
    ])
    expect(keyToActions(ev({ wheel: 1 }), modes.overlay())).toEqual([
      { type: 'registryMove', dir: 1 },
    ])
  })

  it('leaves clicks alone (only the wheel is mapped)', () => {
    // `toKeyEvent` is the guard that keeps a report out of the text buffer; a
    // click therefore reaches the router as "nothing happened".
    expect(keyToActions(toKeyEvent('[<0;10;5M', inkKey()), initialState())).toEqual([])
  })

  it('moves the resume picker cursor instead of the transcript hidden behind it', () => {
    const picker = {
      ...initialState(),
      overlay: SESSIONS_UI,
      sessionPicker: { rows: [], cursor: 0, showAll: false, loading: false },
    }
    expect(keyToActions(ev({ wheel: -1 }), picker)).toEqual([{ type: 'sessionCursor', dir: -1 }])
    expect(keyToActions(ev({ wheel: 1 }), picker)).toEqual([{ type: 'sessionCursor', dir: 1 }])
  })
})

describe('keyToActions — the resume picker owns its keys', () => {
  const picker = () => ({
    ...initialState(),
    overlay: SESSIONS_UI,
    sessionPicker: { rows: [], cursor: 0, showAll: false, loading: false },
  })

  it('maps ↑↓/enter/esc/`a` and nothing else', () => {
    expect(keyToActions(ev({ upArrow: true }), picker())).toEqual([
      { type: 'sessionCursor', dir: -1 },
    ])
    expect(keyToActions(ev({ downArrow: true }), picker())).toEqual([
      { type: 'sessionCursor', dir: 1 },
    ])
    expect(keyToActions(ev({ return: true }), picker())).toEqual([{ type: 'sessionPick' }])
    expect(keyToActions(ev({ escape: true }), picker())).toEqual([{ type: 'sessionsClose' }])
    expect(keyToActions(ev({ input: 'a', text: 'a' }), picker())).toEqual([
      { type: 'sessionsToggleAll' },
    ])
  })

  it('swallows every other key so nothing lands in the prompt behind it', () => {
    // A digit typed here used to reach `inputChar` and would submit as a
    // message the moment the list closed.
    for (const k of ['1', '/', 'x', ' ']) {
      expect(keyToActions(ev({ input: k, text: k }), picker()), k).toEqual([])
    }
  })
})

describe('toKeyEvent — Ink input → our key event', () => {
  it('decodes an SGR wheel sequence, including modifier bits', () => {
    // 64 = wheel up, 65 = wheel down; +4 shift, +8 alt, +16 ctrl.
    expect(toKeyEvent('[<64;10;5M', inkKey()).wheel).toBe(-1)
    expect(toKeyEvent('[<65;10;5M', inkKey()).wheel).toBe(1)
    expect(toKeyEvent('[<68;10;5M', inkKey()).wheel).toBe(-1)
    expect(toKeyEvent('[<80;10;5M', inkKey()).wheel).toBe(-1)
    // Release (`m`) and non-wheel buttons stay unmapped.
    expect(toKeyEvent('[<64;10;5m', inkKey()).wheel).toBeUndefined()
    expect(toKeyEvent('[<0;10;5M', inkKey()).wheel).toBeUndefined()
    expect(toKeyEvent('[<66;10;5M', inkKey()).wheel).toBeUndefined()
  })

  it('keeps a mouse sequence out of the text buffer', () => {
    const e = toKeyEvent('[<65;3;4M', inkKey())
    expect(e.input).toBe('')
    expect(e.text).toBe('')
  })

  it('still routes plain text and ctrl combos as before', () => {
    expect(toKeyEvent('a', inkKey()).input).toBe('a')
    const ctrlC = toKeyEvent('c', inkKey({ ctrl: true }))
    expect(ctrlC.input).toBe('')
    expect(ctrlC.text).toBe('c')
    expect(toKeyEvent('', inkKey({ upArrow: true })).upArrow).toBe(true)
  })
})

describe('chunkToKeyEvents — one read can carry several keys', () => {
  it('leaves a chunk with no control byte exactly as it was', () => {
    // The fast path has to stay literally one event, or every keypress in the app
    // starts travelling a different route than it did before.
    expect(chunkToKeyEvents('hello', inkKey())).toEqual([toKeyEvent('hello', inkKey())])
    expect(chunkToKeyEvents('', inkKey({ upArrow: true }))[0]?.upArrow).toBe(true)
  })

  it('splits text-and-CR into a text event and a submit', () => {
    // The regression: Ink does not split a CR out of a coalesced read, so this
    // arrived as `input: "hi\r", return: false` — Enter lost, CR typed as text.
    const [typedText, enter] = chunkToKeyEvents('hi\r', inkKey())
    expect(typedText?.input).toBe('hi')
    expect(typedText?.return).toBe(false)
    expect(enter?.input).toBe('')
    expect(enter?.return).toBe(true)
  })

  it('never types a control character', () => {
    // A stray ctrl byte is not text: dropping it is the difference between a
    // clean prompt and one with an invisible `^A` in it.
    const events = chunkToKeyEvents('a\x01b', inkKey())
    expect(events.map((e) => e.input).join('')).toBe('ab')
  })

  it('turns a coalesced DEL into a backspace, not a character', () => {
    const events = chunkToKeyEvents('ab\x7f', inkKey())
    expect(events.map((e) => e.input).join('')).toBe('ab')
    expect(events.at(-1)?.backspace).toBe(true)
  })

  it('treats LF as text, because a pasted line break is not Enter', () => {
    // A raw-mode terminal sends CR for the Enter key; an LF reaches us from a
    // paste, and starting a turn per pasted line would be its own bug.
    const events = chunkToKeyEvents('a\nb', inkKey())
    expect(events).toHaveLength(1)
    expect(events[0]?.input).toBe('a\nb')
    expect(events[0]?.return).toBe(false)
  })

  it('submits once per CR', () => {
    const events = chunkToKeyEvents('a\rb\r', inkKey())
    expect(events.filter((e) => e.return)).toHaveLength(2)
    expect(events.map((e) => e.input).join('')).toBe('ab')
  })
})
