import type { Key } from 'ink'
import type { AppAction, AppState } from '../ui-state/reducer.js'

/** One PgUp/PgDn in the plugin-help pager. */
const HELP_PAGE_LINES = 10
import {
  MODULES_UI,
  PLUGIN_HELP_UI,
  PLUGIN_REGISTRY_UI,
  SESSIONS_UI,
  TOOLS_UI,
} from '../plugin/model.js'
import { THINK_PAGE_LINES } from '../ui-state/model.js'
import type { PaletteKind } from '../ui-state/model.js'
import { slashKeyActions } from '../slash/index.js'
import {
  WHEEL_STEP,
  clickFromInput,
  isMouseSequence,
  wheelFromInput,
  type Click,
} from '../lib/mouse.js'

/** A normalized key event (decoupled from Ink's InputKey so it is trivially testable). */
export interface KeyEvent {
  /** Printable text typed by the user (Ink's `input`); '' for pure key presses. */
  input: string
  /** The raw key's text (control chars for combos, ' ' for space). */
  text: string
  return: boolean
  escape: boolean
  backspace: boolean
  tab: boolean
  delete: boolean
  leftArrow: boolean
  rightArrow: boolean
  upArrow: boolean
  downArrow: boolean
  /** Ink 7 reports these directly; the thinking pager owns them. */
  pageUp?: boolean
  pageDown?: boolean
  home?: boolean
  end?: boolean
  ctrl: boolean
  shift: boolean
  meta: boolean
  /**
   * Mouse wheel: -1 = up (older content), 1 = down (towards the live tail).
   * Ink's `Key` has no mouse field, so this is decoded from the raw SGR
   * sequence in `toKeyEvent`. Releases and motion are deliberately unmapped.
   */
  wheel?: -1 | 1
  /**
   * A left-button press, in terminal cells (1-based).
   *
   * Decoded here like the wheel, but NOT routed here: only the App knows where
   * the body band sits on screen (`bandGeometry`), so `keyToActions` passes it
   * through untouched and the App resolves it to a block. Keeping the decode in
   * this seam is what stops the report from being typed into the prompt as
   * literal `[<0;12;8M`.
   */
  click?: Click
}

/**
 * Convert Ink's `Key` + typed input into our normalized `KeyEvent`.
 *
 * For ctrl combos Ink delivers the letter name via `input` (ctrl+c → 'c'), so
 * that is surfaced as `text` and `input` keeps printable text only. Mouse
 * sequences arrive as raw text (`[<64;10;5M`) and are decoded here — this is the
 * seam where Ink's input model meets ours, so it lives with the key routing
 * (and stays testable).
 */
export function toKeyEvent(input: string, key: Key): KeyEvent {
  const wheel = wheelFromInput(input)
  const click = clickFromInput(input)
  // A mouse report is never text: clicks, releases and horizontal wheel turns
  // are dropped here rather than typed into the prompt as `[<0;10;5M`.
  const mouse = isMouseSequence(input)
  return {
    input: mouse || key.ctrl ? '' : input,
    text: key.ctrl ? input : '',
    return: key.return,
    escape: key.escape,
    backspace: key.backspace,
    tab: key.tab,
    delete: key.delete,
    leftArrow: key.leftArrow,
    rightArrow: key.rightArrow,
    upArrow: key.upArrow,
    downArrow: key.downArrow,
    pageUp: key.pageUp,
    pageDown: key.pageDown,
    home: key.home,
    end: key.end,
    ctrl: key.ctrl,
    shift: key.shift,
    meta: key.meta,
    ...(wheel === null ? {} : { wheel }),
    ...(click === null ? {} : { click }),
  }
}

/** The subset of `Key` a synthesized event overrides; everything else is kept. */
function withoutSpecials(key: Key): Key {
  return { ...key, return: false, escape: false, backspace: false, tab: false }
}

/**
 * Split ONE Ink callback into the key events the chunk actually carries.
 *
 * Ink splits ESCAPE sequences out of a coalesced read but not a carriage return:
 * when the terminal hands `"hi\r"` over as a single chunk, Ink reports one key —
 * `input: "hi\r"`, `return: false` — so the Enter is not merely missed, the CR is
 * typed into the prompt as a literal control character. Typing and pressing Enter
 * in one write is what a fast terminal produces, what a paste of a trailing
 * newline produces, and what a pty harness produces when it does not pace itself.
 *
 * ONLY CR submits. A terminal in raw mode sends CR for the Enter key; an LF is
 * what a multi-line paste carries, and starting a turn per pasted line would be a
 * worse bug than the one this fixes — so LF stays text and is never a submit.
 * Stray control bytes are dropped rather than typed (an invisible `^A` in the
 * prompt is a defect nobody can see), while DEL and TAB become their real keys so
 * a coalesced backspace still deletes.
 */
export function chunkToKeyEvents(input: string, key: Key): KeyEvent[] {
  // Fast path: a plain keypress or paste with no control byte splits into itself.
  // Kept so the common case is literally the single event it always was.
  let special = false
  for (const ch of input) {
    if (ch < ' ' || ch === '\x7f') {
      special = true
      break
    }
  }
  if (!special) return [toKeyEvent(input, key)]

  const out: KeyEvent[] = []
  const base = withoutSpecials(key)
  let run = ''
  const flush = (): void => {
    if (!run) return
    const text = run
    run = ''
    out.push(toKeyEvent(text, base))
  }
  for (const ch of input) {
    if (ch === '\r') {
      flush()
      out.push(toKeyEvent('', { ...base, return: true }))
    } else if (ch === '\x7f' || ch === '\x08') {
      flush()
      out.push(toKeyEvent('', { ...base, backspace: true }))
    } else if (ch === '\t') {
      flush()
      out.push(toKeyEvent('', { ...base, tab: true }))
    } else if (ch < ' ' && ch !== '\n') {
      flush() // a stray control byte is not text
    } else {
      run += ch
    }
  }
  flush()
  return out
}

/**
 * Map a normalized key event to a list of reducer actions, given the current
 * state. Routing priority: overlay → menu(submenu) → menu(focus) → layout mode
 * → palette → thinking pager (while focused) → plain input. Global: ctrl+c
 * quits, ctrl+shift+l toggles layout mode; ctrl+m toggles the menu bar focus;
 * ctrl+e toggles the thinking window; ctrl+r cycles the reasoning effort.
 */
export function keyToActions(k: KeyEvent, s: AppState): AppAction[] {
  // Quit is the one binding that outranks EVERY mode: a user pressing ctrl+c
  // inside an overlay, a menu, layout mode, the pager or a palette means "get
  // me out", never "close this surface". It is dispatched as a `quit` action
  // (rather than exiting here) so the teardown — abort the running kernel, hand
  // the terminal back — has exactly one owner: the App's quit effect.
  if (k.ctrl && (k.text === 'c' || k.text === 'C')) return [{ type: 'quit' }]
  // The wheel scrolls the transcript in EVERY mode: it is the one input that
  // means the same thing whether a menu, a palette, layout mode or the pager is
  // on screen. Positive delta = older content (`fitStream` counts up from the
  // live tail), so wheel-UP is +N.
  if (k.wheel !== undefined) {
    // The picker is a fullscreen LIST: a wheel over it moves the row under the
    // cursor. Scrolling the transcript hidden behind it would move nothing the
    // user can see and lose their place when the surface closes.
    if (s.overlay === SESSIONS_UI) {
      return [{ type: 'sessionCursor', dir: k.wheel === -1 ? -1 : 1 }]
    }
    // The same rule for the other cursor-driven lists: a wheel over a fullscreen
    // list moves the row under the cursor. It used to scroll the transcript
    // hidden behind the overlay, which moved nothing the user could see.
    if (s.overlay === PLUGIN_REGISTRY_UI) {
      return [{ type: 'registryMove', dir: k.wheel === -1 ? -1 : 1 }]
    }
    if (s.overlay === MODULES_UI) {
      return [{ type: 'modulesMove', dir: k.wheel === -1 ? -1 : 1, count: s.moduleCount }]
    }
    if (s.overlay === TOOLS_UI) {
      return [{ type: 'toolsMove', dir: k.wheel === -1 ? -1 : 1, count: s.toolCount }]
    }
    if (s.overlay === PLUGIN_HELP_UI) {
      // The help is a long document, not a list: the wheel pages it.
      return [{ type: 'helpScroll', delta: k.wheel === -1 ? -WHEEL_STEP : WHEEL_STEP }]
    }
    return [{ type: 'scroll', delta: k.wheel === -1 ? WHEEL_STEP : -WHEEL_STEP }]
  }

  // Overlay mode: a fullscreen surface owns the whole frame, so its keys win
  // over menu / layout / palette / input. `esc` closes the overlay (a plugin
  // UI or the registry); the registry also navigates with arrows + enter.
  if (s.overlay) return overlayKeys(k, s)

  // Layout mode toggle: accept both Ctrl+L and Ctrl+Shift+L. We deliberately
  // do NOT gate on k.shift: Ink's raw key event can't reliably distinguish the
  // modifier on control combos (Ctrl+Shift+L collapses to Ctrl+L's control
  // code on many terminals) and may report the letter as 'l' or 'L' either
  // way. Matching ctrl + the letter regardless of shift covers both bindings.
  if (k.ctrl && (k.text === 'l' || k.text === 'L')) {
    return [{ type: 'layoutMode', on: !s.layoutMode }]
  }
  // Menu bar focus. A terminal delivers ctrl+m as CR — the same byte as Enter —
  // so the ctrl form can only ever fire when a terminal reports it apart from
  // `return`; alt+m is the binding that actually works everywhere, and the
  // reason the menu bar is not a dead surface.
  if (
    // `input`, not `text`: `toKeyEvent` only fills `text` for ctrl combos.
    (k.meta && (k.input === 'm' || k.input === 'M')) ||
    (k.ctrl && k.text === 'm' && !k.return && !k.upArrow && !k.downArrow)
  ) {
    return s.menu.active === null ? [{ type: 'menuNav', dir: 1 }] : [{ type: 'closeMenu' }]
  }
  // Thinking window toggle — global, so it also collapses while the pager owns
  // the navigation keys.
  if (k.ctrl && (k.text === 'e' || k.text === 'E')) return [{ type: 'thinkToggle' }]
  // Tool output toggle — global too: the row you want to read is the one that
  // just finished, whatever surface currently owns the keys.
  if (k.ctrl && (k.text === 'o' || k.text === 'O')) return [{ type: 'toolToggle' }]
  // Reasoning effort cycle (off→none→minimal→low→medium→high→xhigh→max→off).
  if (k.ctrl && (k.text === 'r' || k.text === 'R')) return [{ type: 'cycleReasoning' }]
  // Ctrl+N starts a fresh session. The slash registry has advertised `Ctrl+N`
  // beside `/new` all along; until now nothing was bound, so the one shortcut the
  // menu promised was the one that did nothing.
  if (k.ctrl && (k.text === 'n' || k.text === 'N')) return [{ type: 'runCommand', name: 'new' }]
  if (s.menu.open) return menuKeys(k)
  if (s.menu.active !== null) return menuFocusKeys(k)
  if (s.layoutMode) return layoutKeys(k, s)
  if (s.palette) return paletteKeys(k, s.palette.kind)
  // The thinking pager owns navigation ONLY while focused: every other key
  // still falls through to the prompt.
  if (s.thinkView?.focus) {
    const paged = thinkKeys(k)
    if (paged) return paged
  }
  // Page/Home/End drive the BODY viewport when the pager is not focused. They
  // used to be swallowed by the thinking window even unfocused, so the stream
  // had no page keys at all — "paging does nothing".
  const bodyEdge = bodyNavKeys(k, s)
  if (bodyEdge) return bodyEdge
  return inputKeys(k)
}

/** One viewport per PgUp/PgDn, minus a line of overlap so nothing is skipped. */
function pageStep(s: AppState): number {
  return Math.max(1, s.viewRows - 2)
}

/**
 * Body-viewport navigation, available whenever the pager is not focused:
 * PgUp/PgDn page, Home/End jump to the oldest/newest row. Deltas are POSITIVE
 * for "older content" — `fitStream` counts the offset up from the live tail.
 */
function bodyNavKeys(k: KeyEvent, s: AppState): AppAction[] | null {
  if (k.pageUp) return [{ type: 'scroll', delta: pageStep(s) }]
  if (k.pageDown) return [{ type: 'scroll', delta: -pageStep(s) }]
  if (k.home) return [{ type: 'scrollEdge', to: 'top' }]
  if (k.end) return [{ type: 'scrollEdge', to: 'bottom' }]
  return null
}

/** Navigation keys owned by the focused thinking window. */
function thinkKeys(k: KeyEvent): AppAction[] | null {
  if (k.escape) return [{ type: 'thinkClose' }]
  if (k.upArrow) return [{ type: 'thinkScroll', delta: -1 }]
  if (k.downArrow) return [{ type: 'thinkScroll', delta: 1 }]
  return thinkEdgeKeys(k)
}

/** The unbound page/jump keys — thinking-window navigation in every mode. */
function thinkEdgeKeys(k: KeyEvent): AppAction[] | null {
  if (k.pageUp) return [{ type: 'thinkScroll', delta: -THINK_PAGE_LINES }]
  if (k.pageDown) return [{ type: 'thinkScroll', delta: THINK_PAGE_LINES }]
  if (k.home) return [{ type: 'thinkEdge', to: 'home' }]
  if (k.end) return [{ type: 'thinkEdge', to: 'end' }]
  return null
}

/**
 * The registry's one-line declaration prompt owns the keys while it is open.
 *
 * Letters are TEXT here, not commands: `d`, `x` and `r` are how the LIST is
 * managed, and a plugin id or a command line contains them constantly. Escape
 * leaves, enter commits — and ctrl+c still quits, because that check runs ahead
 * of every mode.
 */
function addLineKeys(k: KeyEvent): AppAction[] {
  if (k.escape) return [{ type: 'pluginAddCancel' }]
  if (k.return) return [{ type: 'pluginAddCommit' }]
  if (k.backspace) return [{ type: 'pluginAddBackspace' }]
  if (k.ctrl || !k.input) return []
  return [...k.input].map((ch) => ({ type: 'pluginAddInput', ch }) as AppAction)
}

function overlayKeys(k: KeyEvent, s: AppState): AppAction[] {
  // The session picker owns its keys completely: every unbound key is SWALLOWED
  // rather than falling through to `typed`, because a digit (or a `/`) typed
  // here would otherwise land in the prompt behind a fullscreen list and
  // submit as a message when the list closes.
  //
  // Matched on `input`, not `text`, for the reason the registry records below:
  // `text` is blanked for a bare keypress, so `a` would bind to ctrl+a and the
  // advertised letter would do nothing.
  if (s.overlay === SESSIONS_UI) {
    if (k.escape) return [{ type: 'sessionsClose' }]
    if (k.upArrow) return [{ type: 'sessionCursor', dir: -1 }]
    if (k.downArrow) return [{ type: 'sessionCursor', dir: 1 }]
    if (k.return) return [{ type: 'sessionPick' }]
    if (k.input === 'a') return [{ type: 'sessionsToggleAll' }]
    return []
  }

  // The declaration line comes FIRST, escape included: with it open, escape means
  // "never mind this line", and letting it fall through would close the whole
  // registry and silently discard what was being typed.
  if (s.overlay === PLUGIN_REGISTRY_UI && s.registryAdd !== null) return addLineKeys(k)
  if (k.escape) return [{ type: 'pluginClose', uiId: s.overlay! }]
  if (s.overlay === PLUGIN_HELP_UI) {
    // A pager, not a list: the contract is longer than the terminal, so it
    // scrolls. Without this the keys fell through to `[]` and the bottom of the
    // document was simply unreachable.
    if (k.upArrow) return [{ type: 'helpScroll', delta: -1 }]
    if (k.downArrow) return [{ type: 'helpScroll', delta: 1 }]
    if (k.pageUp) return [{ type: 'helpScroll', delta: -HELP_PAGE_LINES }]
    if (k.pageDown) return [{ type: 'helpScroll', delta: HELP_PAGE_LINES }]
    return []
  }
  if (s.overlay === PLUGIN_REGISTRY_UI) {
    if (k.upArrow) return [{ type: 'registryMove', dir: -1 }]
    if (k.downArrow) return [{ type: 'registryMove', dir: 1 }]
    if (k.return) return [{ type: 'registryEnter' }]
    // Manage the row under the cursor. The reducer resolves WHICH row and refuses
    // the ones that cannot be acted on (a mounted UI, a config-declared server),
    // so the routing here stays a plain map from key to intent.
    //
    // Matched on `input`, NOT `text`: `text` carries the letter of a CTRL COMBO
    // (`toKeyEvent` blanks it for a bare keypress), so reading it here bound the
    // management keys to ctrl+d / ctrl+x / ctrl+r and left the plain letters —
    // the ones the footer advertises — doing nothing at all. ctrl+d already means
    // something else (pull a plugin UI fullscreen) and ctrl+r cycles reasoning.
    // Declare a new server. The only way in that does not mean finding and
    // editing config.json by hand.
    if (k.input === 'a') return [{ type: 'pluginAddOpen' }]
    // `h` — help on writing one. Matched on `input` for the reason above: `text`
    // is blanked for a bare keypress, so reading it here would bind help to a
    // ctrl combo and leave the advertised plain letter doing nothing.
    if (k.input === 'h') return [{ type: 'pluginHelpOpen' }]
    if (k.input === 'd') return [{ type: 'pluginManage', op: 'toggle' }]
    if (k.input === 'x') return [{ type: 'pluginManage', op: 'remove' }]
    if (k.input === 'r') return [{ type: 'pluginManage', op: 'reload' }]
  }
  if (s.overlay === MODULES_UI) {
    if (k.upArrow) return [{ type: 'modulesMove', dir: -1, count: s.moduleCount }]
    if (k.downArrow) return [{ type: 'modulesMove', dir: 1, count: s.moduleCount }]
    // `enter` and `space` both toggle — the registry above uses `d`, but there is
    // nothing else to do on a module row, so the obvious key is the right one.
    //
    // Matched on `input`, NOT `text`: the registry's comment records what reading
    // `text` cost there (the management keys silently bound to ctrl combos and
    // the plain letters did nothing), and space is exactly the character that
    // would go missing.
    if (k.return || k.input === ' ') {
      const id = s.moduleOrder[s.modulesCursor]
      return id ? [{ type: 'modulesToggle', id }] : []
    }
  }
  if (s.overlay === TOOLS_UI) {
    // 147 rows with no way to search was a first screen, not an inventory.
    if (k.upArrow) return [{ type: 'toolsMove', dir: -1, count: s.toolCount }]
    if (k.downArrow) return [{ type: 'toolsMove', dir: 1, count: s.toolCount }]
    if (k.pageUp) return [{ type: 'toolsMove', dir: -10, count: s.toolCount }]
    if (k.pageDown) return [{ type: 'toolsMove', dir: 10, count: s.toolCount }]
    if (k.backspace) return [{ type: 'toolsQueryBackspace' }]
    // Letters are a QUERY here, matched on `input` for the reason the registry
    // records above: `text` is blanked for a plain keypress.
    if (k.ctrl || !k.input) return []
    return [...k.input].map((ch) => ({ type: 'toolsQueryInput', ch }) as AppAction)
  }
  // A plugin overlay is its own surface; only `esc` is routed from here.
  return []
}

function menuKeys(k: KeyEvent): AppAction[] {
  if (k.escape) return [{ type: 'closeMenu' }]
  if (k.return) return [{ type: 'menuPick' }]
  if (k.leftArrow) return [{ type: 'menuNav', dir: -1 }]
  if (k.rightArrow) return [{ type: 'menuNav', dir: 1 }]
  if (k.upArrow) return [{ type: 'menuMove', dir: -1 }]
  if (k.downArrow) return [{ type: 'menuMove', dir: 1 }]
  return typed(k)
}

function menuFocusKeys(k: KeyEvent): AppAction[] {
  if (k.escape) return [{ type: 'closeMenu' }]
  if (k.return) return [{ type: 'menuOpen' }]
  if (k.leftArrow) return [{ type: 'menuNav', dir: -1 }]
  if (k.rightArrow) return [{ type: 'menuNav', dir: 1 }]
  return []
}

function layoutKeys(k: KeyEvent, s: AppState): AppAction[] {
  if (k.escape)
    return s.layoutGrabbing ? [{ type: 'layoutRelease' }] : [{ type: 'layoutMode', on: false }]
  if (k.return) {
    return s.layoutGrabbing ? [{ type: 'layoutRelease' }] : [{ type: 'layoutGrab' }]
  }
  if (k.leftArrow) {
    return s.layoutGrabbing
      ? [{ type: 'moveChip', id: s.chipOrder[s.layoutFocus] ?? '', dir: -1 }]
      : [{ type: 'layoutFocus', dir: -1 }]
  }
  if (k.rightArrow) {
    return s.layoutGrabbing
      ? [{ type: 'moveChip', id: s.chipOrder[s.layoutFocus] ?? '', dir: 1 }]
      : [{ type: 'layoutFocus', dir: 1 }]
  }
  if (k.tab) return [{ type: 'layoutFocus', dir: 1 }]
  return []
}

function paletteKeys(k: KeyEvent, kind: PaletteKind): AppAction[] {
  if (k.escape) return [{ type: 'closePalette' }]
  if (k.return) return [{ type: 'paletteEnter' }]
  // The slash palette owns tab-completion; the contract lives in src/slash.
  if (kind === '/') {
    const slash = slashKeyActions(k)
    if (slash) return slash
  }
  if (k.upArrow) return [{ type: 'paletteMove', dir: -1 }]
  if (k.downArrow) return [{ type: 'paletteMove', dir: 1 }]
  if (k.backspace) return [{ type: 'inputBackspace' }]
  if (k.leftArrow) return [{ type: 'inputMove', dir: -1 }]
  if (k.rightArrow) return [{ type: 'inputMove', dir: 1 }]
  return typed(k)
}

function inputKeys(k: KeyEvent): AppAction[] {
  if (k.return) return [{ type: 'submit' }]
  if (k.backspace) return [{ type: 'inputBackspace' }]
  if (k.leftArrow) return [{ type: 'inputMove', dir: -1 }]
  if (k.rightArrow) return [{ type: 'inputMove', dir: 1 }]
  // ↑ reads back through the stream (older content = larger offset), ↓ returns
  // toward the live tail. These were inverted, so from the tail ↑ was clamped
  // to a no-op and scrolling looked broken.
  if (k.upArrow) return [{ type: 'scroll', delta: 1 }]
  if (k.downArrow) return [{ type: 'scroll', delta: -1 }]
  return typed(k)
}

/** Printable text → one `inputChar` per char (a paste dispatches each). */
function typed(k: KeyEvent): AppAction[] {
  if (!k.input || k.ctrl || k.meta) return []
  const chars = [...k.input]
  return chars.map((ch) => ({ type: 'inputChar', ch }) as AppAction)
}
