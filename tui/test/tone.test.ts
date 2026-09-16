/**
 * Every tone has a colour, and the syntax tones are distinguishable from the
 * body text they sit among.
 *
 * `toneColor` is the single place a tone becomes a terminal colour. A tone with
 * no case falls through to the body ink, which is exactly the bug this file
 * exists to catch: the code would render, look plausible, and be uniformly
 * uncoloured — the failure mode nobody notices.
 */
import { describe, expect, it } from 'vitest'
import { toneColor, ALL_TONES } from '../src/stream/tone.js'
import { theme } from '../src/theme.js'

describe('toneColor — every tone is realised', () => {
  it('covers every declared tone', () => {
    for (const tone of ALL_TONES) {
      expect(toneColor(tone), `tone ${tone}`).toMatch(/^#[0-9a-fA-F]{6}$/)
    }
  })

  it('gives the syntax tones their own colours, not the body ink', () => {
    const syntax = ['kw', 'name', 'str', 'num', 'comment'] as const
    for (const tone of syntax) {
      expect(toneColor(tone), `tone ${tone}`).not.toBe(theme.ink)
    }
  })

  it('keeps the syntax tones mutually distinct', () => {
    const syntax = ['kw', 'name', 'str', 'num', 'comment'] as const
    const seen = syntax.map((t) => toneColor(t))
    expect(new Set(seen).size).toBe(syntax.length)
  })

  it('reuses the existing palette rather than inventing a parallel one', () => {
    // `name` is the tool blue (a name is a name) and `comment` the dim grey —
    // both already exist, so the syntax set adds colour without new ones.
    expect(toneColor('name')).toBe(theme.tool)
    expect(toneColor('comment')).toBe(theme.dim)
  })

  it('leaves the body text on the body ink', () => {
    expect(toneColor('text')).toBe(theme.ink)
  })
})
