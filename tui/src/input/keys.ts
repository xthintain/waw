import type { AppAction, AppState } from '../ui-state/reducer.js'
import { PLUGIN_REGISTRY_UI } from '../plugin/model.js'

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
  ctrl: boolean
  shift: boolean
  meta: boolean
}

/**
 * Map a normalized key event to a list of reducer actions, given the current
 * state. Routing priority: overlay → menu(submenu) → menu(focus) → layout mode
 * → palette → plain input. Global: ctrl+shift+l toggles layout mode; ctrl+m
 * toggles the menu bar focus. `ctrl+c` is left to the process handler (not
 * dispatched).
 */
export function keyToActions(k: KeyEvent, s: AppState): AppAction[] {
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
  if (k.ctrl && k.text === 'm' && !k.return && !k.upArrow && !k.downArrow) {
    return s.menu.active === null ? [{ type: 'menuNav', dir: 1 }] : [{ type: 'closeMenu' }]
  }
  if (s.menu.open) return menuKeys(k)
  if (s.menu.active !== null) return menuFocusKeys(k)
  if (s.layoutMode) return layoutKeys(k, s)
  if (s.palette) return paletteKeys(k)
  return inputKeys(k)
}

function overlayKeys(k: KeyEvent, s: AppState): AppAction[] {
  if (k.escape) return [{ type: 'pluginClose', uiId: s.overlay! }]
  if (s.overlay === PLUGIN_REGISTRY_UI) {
    if (k.upArrow) return [{ type: 'registryMove', dir: -1 }]
    if (k.downArrow) return [{ type: 'registryMove', dir: 1 }]
    if (k.return) return [{ type: 'registryEnter' }]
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

function paletteKeys(k: KeyEvent): AppAction[] {
  if (k.escape) return [{ type: 'closePalette' }]
  if (k.return) return [{ type: 'paletteEnter' }]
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
  if (k.upArrow) return [{ type: 'scroll', dir: -1 }]
  if (k.downArrow) return [{ type: 'scroll', dir: 1 }]
  return typed(k)
}

/** Printable text → one `inputChar` per char (a paste dispatches each). */
function typed(k: KeyEvent): AppAction[] {
  if (!k.input || k.ctrl || k.meta) return []
  const chars = [...k.input]
  return chars.map((ch) => ({ type: 'inputChar', ch }) as AppAction)
}
