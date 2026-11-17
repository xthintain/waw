/**
 * The visual vocabulary must be legible on the terminal it actually runs in.
 *
 * Two failures are pinned here, both from the "hard to read" report:
 *
 *   1. A glyph the font does not have is drawn by a FALLBACK face — a serif, an
 *      emoji font, a CJK face — at its own weight and height. Sixteen of the
 *      drawn symbols used to do that. `assertIconWidths` already pins WIDTH; this
 *      pins EXISTENCE against a real font's cmap.
 *   2. The palette was tuned for a near-black background and the app does not
 *      paint one, so on a light terminal body text measured 1.16:1. Every text
 *      token in both variants must clear WCAG AA (4.5:1) against its own bg.
 *
 * The font is read from disk (JetBrains Mono ships with the dev image). When it
 * is absent the existence check is SKIPPED rather than silently passing with an
 * empty set — a test that cannot run says so.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { theme, glyph, THEME_VARIANTS, type Theme } from '../src/theme.js'
import { TOOL_ICONS, assertIconWidths, toolStyle } from '../src/stream/tool-icon.js'
import { strWidth } from '../src/lib/ea-width.js'
import { relativeLuminance, modeForBackground, parseOsc11 } from '../src/lib/terminal-theme.js'

const FONT_CANDIDATES = [
  '/usr/share/fonts/TTF/JetBrainsMono-Regular.ttf',
  '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf',
]

/** Codepoints present in a TrueType font's cmap (formats 4 and 12). */
function cmapCodepoints(path: string): Set<number> {
  const data = readFileSync(path)
  const numTables = data.readUInt16BE(4)
  let cmapOffset = -1
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16
    if (data.toString('latin1', rec, rec + 4) === 'cmap') cmapOffset = data.readUInt32BE(rec + 8)
  }
  if (cmapOffset < 0) return new Set()
  const subtableCount = data.readUInt16BE(cmapOffset + 2)
  let best = -1
  for (let i = 0; i < subtableCount; i++) {
    const rec = cmapOffset + 4 + i * 8
    const platform = data.readUInt16BE(rec)
    const encoding = data.readUInt16BE(rec + 2)
    const offset = cmapOffset + data.readUInt32BE(rec + 4)
    if (
      (platform === 3 && (encoding === 10 || encoding === 1)) ||
      (platform === 0 && (encoding === 4 || encoding === 3))
    ) {
      best = offset
    }
  }
  if (best < 0) return new Set()
  const format = data.readUInt16BE(best)
  const cps = new Set<number>()
  if (format === 4) {
    const segX2 = data.readUInt16BE(best + 6)
    const segments = segX2 / 2
    for (let i = 0; i < segments; i++) {
      const end = data.readUInt16BE(best + 14 + i * 2)
      const start = data.readUInt16BE(best + 16 + segX2 + i * 2)
      if (start === 0xffff) continue
      for (let cp = start; cp <= end; cp++) cps.add(cp)
    }
  } else if (format === 12) {
    const groups = data.readUInt32BE(best + 12)
    for (let i = 0; i < groups; i++) {
      const p = best + 16 + i * 12
      const start = data.readUInt32BE(p)
      const end = data.readUInt32BE(p + 4)
      for (let cp = start; cp <= end; cp++) cps.add(cp)
    }
  }
  return cps
}

/** WCAG contrast ratio between two hex colours. */
function contrast(a: string, b: string): number {
  const rgb = (h: string) => ({
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  })
  const la = relativeLuminance(rgb(a))
  const lb = relativeLuminance(rgb(b))
  const hi = Math.max(la, lb)
  const lo = Math.min(la, lb)
  return (hi + 0.05) / (lo + 0.05)
}

const fontPath = FONT_CANDIDATES.find((p) => existsSync(p))

/** Every character the interface DRAWS as a glyph (not text content). */
function drawnGlyphs(): string[] {
  const fromTheme = Object.values(glyph) as string[]
  const fromTools = [...TOOL_ICONS]
  return [...new Set([...fromTheme, ...fromTools])]
}

describe('the drawn glyph set is monospaced and present in the font', () => {
  it('uses one column for every interface glyph', () => {
    const bad = drawnGlyphs().filter((g) => strWidth(g) !== 1)
    expect(bad, `glyphs wider than one column: ${bad.join(' ')}`).toEqual([])
  })

  it('registers no tool icon wider than its budget', () => {
    expect(assertIconWidths()).toEqual([])
  })

  it('draws nothing with emoji presentation', () => {
    // `⚡` used to sit in the reasoning chip. It IS in the font's cmap and IS one
    // column as a text run, so both checks above passed — and the terminal still
    // drew it two cells wide in a colour emoji face, breaking the row's
    // alignment and its baseline. A glyph either has the default emoji
    // presentation or it does not; this asks the Unicode property, not a list.
    const emoji = drawnGlyphs().filter((g) => /\p{Extended_Pictographic}/u.test(g))
    expect(emoji, `these draw in an emoji face: ${emoji.join(' ')}`).toEqual([])
  })

  it.skipIf(!fontPath)('has a glyph for every symbol it draws', () => {
    const cmap = cmapCodepoints(fontPath!)
    expect(cmap.size).toBeGreaterThan(500)
    const missing = drawnGlyphs().filter((g) => !cmap.has(g.codePointAt(0)!))
    expect(
      missing,
      `these have no glyph in ${fontPath} and would be drawn by a fallback face: ${missing.join(' ')}`,
    ).toEqual([])
  })

  it('resolves every tool category to a single glyph', () => {
    for (const name of ['shell::exec', 'fs::read_file', 'web::search', 'misc::echo', 'nope::x']) {
      expect(strWidth(toolStyle(name).icon)).toBe(1)
    }
  })
})

describe('both palette variants are readable on their own background', () => {
  /** Tokens that carry TEXT. Lines and bands are structural, not read. */
  const TEXT_TOKENS: (keyof Theme)[] = [
    'ink',
    'dim',
    'accent',
    'tool',
    'think',
    'thinkText',
    'ok',
    'err',
    'warn',
    'out',
    'kw',
    'str',
    'num',
  ]

  for (const [mode, palette] of Object.entries(THEME_VARIANTS)) {
    it(`${mode}: every text token clears WCAG AA on its own bg`, () => {
      const failures = TEXT_TOKENS.map((key) => ({
        key,
        ratio: contrast(palette[key], palette.bg),
      })).filter((r) => r.ratio < 4.5)
      expect(
        failures.map((f) => `${f.key} ${palette[f.key]} = ${f.ratio.toFixed(2)}:1`),
        `${mode} variant has unreadable text tokens`,
      ).toEqual([])
    })

    it(`${mode}: accent is chromatically distinct from body text`, () => {
      // NOT a contrast ratio: accent and ink may sit at similar luminance (teal
      // on near-black is 11.7:1, ink 14.6:1 — a ratio of 1.25) and still be
      // unmistakable, because one is saturated and the other is neutral. What
      // makes a highlighted run read as a highlight is the CHROMA difference.
      const sat = (hex: string): number => {
        const max = Math.max(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)))
        const min = Math.min(...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)))
        return max === 0 ? 0 : (max - min) / max
      }
      expect(Math.abs(sat(palette.accent) - sat(palette.ink))).toBeGreaterThan(0.25)
    })
  }

  it('picks the light variant for a paper-coloured terminal', () => {
    expect(modeForBackground(parseOsc11('\u001b]11;rgb:ffff/eeee/ffff\u0007'))).toBe('light')
  })

  it('picks the dark variant for a near-black terminal', () => {
    expect(modeForBackground(parseOsc11('\u001b]11;rgb:0a0a/0e0e/1616\u0007'))).toBe('dark')
  })

  it('falls back to dark when the terminal does not answer', () => {
    expect(modeForBackground(null)).toBe('dark')
  })
})

describe('the live palette defaults to the shipped dark variant', () => {
  it('carries the original board values', () => {
    expect(THEME_VARIANTS.dark.ink).toBe('#D8E0EE')
    expect(THEME_VARIANTS.dark.accent).toBe('#45E0C0')
    expect(THEME_VARIANTS.dark.bg).toBe('#0A0E16')
    expect(theme.bg).toBe(THEME_VARIANTS.dark.bg)
  })

  it('lightens `dim`, the one value changed for legibility', () => {
    // #5B6B80 measured 3.55:1 on the dark bg and is used for real text (tool
    // output, hints, chrome labels), not only for lines — so it now clears AA.
    expect(THEME_VARIANTS.dark.dim).toBe('#74849C')
  })
})
