/**
 * One-line text fitting for terminal rows.
 *
 * Ink wraps an over-long `<Text>` into as many rows as it needs, which is how a
 * list row silently outgrows the row budget it was measured against. Every row
 * that cannot afford to wrap (palette entries, panel rows, the welcome card)
 * clips through here instead, ending in an honest `…`.
 *
 * Widths are display columns, not code units: these strings are Chinese often
 * enough that `String#length` would cut a double-width glyph in half.
 */
import { strWidth } from './ea-width.js'

/** Fit `text` into `max` display columns, ending in `…` when it had to shrink. */
export function clipText(text: string, max: number): string {
  if (max <= 0) return ''
  if (strWidth(text) <= max) return text
  if (max === 1) return '…'
  let out = ''
  let width = 0
  for (const ch of text) {
    const cw = strWidth(ch)
    if (width + cw > max - 1) break
    out += ch
    width += cw
  }
  return `${out}…`
}
