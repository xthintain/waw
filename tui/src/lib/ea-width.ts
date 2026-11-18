/**
 * Terminal display width for the stream's row budget. Ink wraps rendered text
 * at `stdout.columns` with East-Asian-Aware width, so the budget must count
 * the same wrapping — otherwise one logical line that folds into two visual
 * rows silently overflows the frame and paints over the pinned footer. This
 * mirrors the practical subset: CJK / fullwidth / wide emoji count 2 columns,
 * combining marks and controls 0, everything else 1.
 */
const WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f], // Hangul Jamo
  [0x2e80, 0x303e], // CJK Radicals · Kangxi · CJK Symbols/Punctuation
  [0x3041, 0x33ff], // Hiragana · Katakana · Bopomofo · CJK Compat
  [0x3400, 0x4dbf], // CJK Ext A
  [0x4e00, 0x9fff], // CJK Unified
  [0xa000, 0xa4cf], // Yi
  [0xa960, 0xa97f], // Hangul Jamo Extended-A
  [0xac00, 0xd7a3], // Hangul Syllables
  [0xf900, 0xfaff], // CJK Compat Ideographs
  [0xfe10, 0xfe19], // Vertical forms
  [0xfe30, 0xfe6f], // CJK Compat Forms
  [0xff00, 0xff60], // Fullwidth Forms
  [0xffe0, 0xffe6], // Fullwidth Signs
  [0x1f300, 0x1f64f], // Emoji (hands, faces — the input row's 😊)
  [0x1f680, 0x1f6ff], // Emoji (rocket …)
  [0x1f900, 0x1f9ff], // Emoji Supplement
  [0x20000, 0x2fffd], // CJK Ext B
  [0x30000, 0x3fffd], // CJK Ext C–F
]

function charWidth(cp: number): number {
  if (cp === 0) return 0
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0 // controls
  if (cp >= 0x0300 && cp <= 0x036f) return 0 // combining diacritics
  for (const [lo, hi] of WIDE) if (cp >= lo && cp <= hi) return 2
  return 1
}

/** Display columns a string occupies (the width Ink wraps against). */
export function strWidth(s: string): number {
  let w = 0
  for (const ch of s) w += charWidth(ch.codePointAt(0) ?? 0)
  return w
}

/**
 * Visual rows a single logical line occupies when wrapped at `width` columns.
 * Without a usable width (test/pipe) every line is counted as one row — the
 * unbounded legacy behavior.
 *
 * WHY THIS IS NOT `ceil(width / columns)`. Ink wraps with `wrap-ansi`
 * (`{ trim: false, hard: true }`), which breaks at WORD boundaries: a word that
 * does not fit moves to the next row whole instead of filling the row to its last
 * column. Chinese prose with a few Latin terms in it has spaces, so the rounding
 * error is real — measured against a stored session: a 197-column line at 99
 * columns is 2 rows by the ceil rule and 3 rows on screen. One uncharged row per
 * such line is exactly how the body band overflowed its box and printed on the
 * frame's bottom border. So the count mirrors the wrapper's own loop, and
 * `ea-width.test.ts` compares it against real Ink output.
 */
export function lineRows(line: string, width?: number): number {
  if (!width || width <= 0) return 1
  return wrapRowCount(line, width)
}

/** Per-code-point widths: the token stream `wrapWord` walks when hard-splitting. */
function tokenWidths(word: string): number[] {
  const out: number[] = []
  for (const ch of word) out.push(charWidth(ch.codePointAt(0) ?? 0))
  return out
}

/**
 * Mirror of `wrap-ansi`'s `exec()` for one line with `{ trim: false, hard: true }`
 * (the options Ink passes), counting rows instead of building strings.
 *
 * A separator space is always re-added (`trim: false`), which is why a line of
 * pure spaces still occupies its row. A word wider than the line is hard-split
 * by `wrapWord`, whose own arithmetic decides whether it starts on the current
 * row or a fresh one, so it is reproduced rather than estimated.
 */
function wrapRowCount(line: string, width: number): number {
  const words = line.split(' ')
  const rowWidths: number[] = [0]
  let isFirst = true
  for (const word of words) {
    let rowLength = rowWidths[rowWidths.length - 1]!
    if (!isFirst) {
      if (rowLength >= width) {
        rowWidths.push(0)
        rowLength = 0
      }
      rowLength += 1
      rowWidths[rowWidths.length - 1] = rowLength
    }
    isFirst = false
    const w = strWidth(word)
    if (w > width) {
      const tokens = tokenWidths(word)
      let visible = rowLength
      for (let k = 0; k < tokens.length; k++) {
        const tw = tokens[k]!
        if (tw > 0 && visible > 0 && visible + tw > width) {
          rowWidths.push(0)
          visible = 0
        }
        visible += tw
        rowWidths[rowWidths.length - 1] = visible
        if (visible === width && k < tokens.length - 1) {
          rowWidths.push(0)
          visible = 0
        }
      }
      continue
    }
    if (rowLength + w > width && rowLength > 0 && w > 0) {
      rowWidths.push(0)
      rowLength = 0
    }
    rowWidths[rowWidths.length - 1] = rowLength + w
  }
  return rowWidths.length
}
