/**
 * Terminal mouse reporting.
 *
 * Ink has no mouse support at all, so the only route is the terminal protocol:
 * switch on SGR-encoded reporting, and the wheel arrives on stdin as an escape
 * sequence that `useInput` hands through verbatim (`'[<64;10;5M'` = wheel up,
 * `'[<65;10;5M'` = wheel down — Ink strips the leading ESC, and its `name` is
 * empty, so the sequence is the only signal available).
 *
 * Mode 1000 = press / release / wheel only. NOT 1002 or 1003: those add drag
 * and motion events, which would flood the input handler with junk while the
 * user is just moving the pointer.
 *
 * Trade-off, stated plainly: while reporting is on, the terminal stops doing
 * its own drag-to-select. Windows Terminal (and most others) still select while
 * Shift is held, and we switch reporting off again on exit.
 */
const MOUSE_ON = '\u001B[?1000h\u001B[?1006h'
const MOUSE_OFF = '\u001B[?1000l\u001B[?1006l'

export function enableMouse(out: NodeJS.WriteStream = process.stdout): void {
  out.write(MOUSE_ON)
}

export function disableMouse(out: NodeJS.WriteStream = process.stdout): void {
  out.write(MOUSE_OFF)
}

/**
 * SGR mouse button field → the event, or `null` when it is not a vertical wheel.
 *
 * Bit layout: 0-1 button (0 left / 1 middle / 2 right / 3 release), 2 shift,
 * 3 alt, 4 ctrl, 5 motion, 6 wheel. So "wheel" is bit 6, and the two low bits
 * say which way: 0 = up, 1 = down, 2/3 = horizontal.
 */
export function wheelFromInput(input: string): -1 | 1 | null {
  const m = /^\[<(\d+);\d+;\d+([Mm])$/.exec(input)
  // A wheel notch is reported as a PRESS only; `m` (release) never means scroll.
  if (!m || m[2] === 'm') return null
  const code = Number(m[1])
  if ((code & 64) === 0) return null
  const button = code & 3
  if (button === 0) return -1
  if (button === 1) return 1
  return null
}

/**
 * Is this raw input a mouse report of any kind (click, release, motion, wheel)?
 * Everything the terminal reports must be SWALLOWED — a sequence that falls
 * through to the input buffer shows up as literal `[<0;10;5M` in the prompt.
 */
export function isMouseSequence(input: string): boolean {
  return mouseButtonCode(input) !== null
}

function mouseButtonCode(input: string): number | null {
  const m = /^\[<(\d+);\d+;\d+[Mm]$/.exec(input)
  return m ? Number(m[1]) : null
}

/** A left-button press at a cell, in terminal coordinates (1-based). */
export interface Click {
  /** Column, 1-based — what the SGR report says. */
  x: number
  /** Row, 1-based — what the SGR report says. */
  y: number
}

/**
 * A left-button PRESS as a click, or `null`.
 *
 * Only the press (`M`) counts. The release (`m`) follows every click and would
 * turn one tap into two toggles, and the motion bit (32) reports drags, which
 * would expand whatever the pointer passed over. Ctrl/shift/alt and the wheel
 * are excluded for the same reason — this is the plain "tap this row" gesture.
 */
export function clickFromInput(input: string): Click | null {
  const m = /^\[<(\d+);(\d+);(\d+)([Mm])$/.exec(input)
  if (!m || m[4] === 'm') return null
  const code = Number(m[1])
  // Wheel (bit 6), motion (bit 5), or a non-left button: not a click.
  if ((code & 64) !== 0 || (code & 32) !== 0) return null
  if ((code & 3) !== 0) return null
  // Modifiers make it a different gesture (shift-click is the terminal's own
  // drag-select escape hatch), so it is not ours to consume as a tap.
  if ((code & 28) !== 0) return null
  return { x: Number(m[2]), y: Number(m[3]) }
}

/**
 * Rows one wheel notch scrolls. SIX, not three: at the body's 1.5 leading every
 * other visual row is a gap, so 3 visual rows moves barely one line of text —
 * a notch has to be measured in visual rows to feel like ~3 lines of prose.
 */
export const WHEEL_STEP = 6
