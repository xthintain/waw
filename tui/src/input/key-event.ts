import type { Click } from '../lib/mouse.js'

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
