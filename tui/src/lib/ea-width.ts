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
 */
export function lineRows(line: string, width?: number): number {
  if (!width || width <= 0) return 1
  const w = strWidth(line)
  return Math.max(1, Math.ceil(w / width))
}
