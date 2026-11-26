import { describe, expect, it } from 'vitest'
import { deltaTint, scaleTintAlpha, tintScaleForScrim } from './tint'
import { THEMES, themeById } from '../wallpaper-themes'
import { themeCss } from '../wallpaper-theme-css'

describe('scrim → tint scale', () => {
  it('maps the three scrims and falls back to mid', () => {
    expect(tintScaleForScrim('weak')).toBe(1)
    expect(tintScaleForScrim('mid')).toBe(0.85)
    expect(tintScaleForScrim('strong')).toBe(0.62)
    expect(tintScaleForScrim(undefined)).toBe(0.85)
    expect(tintScaleForScrim('nonsense')).toBe(0.85)
  })

  it('scales four-part colours and leaves opaque ones alone', () => {
    expect(scaleTintAlpha('rgba(252,249,243,.78)', 0.5)).toBe('rgba(252, 249, 243, 0.39)')
    expect(scaleTintAlpha('linear-gradient(180deg, rgba(1,2,3,0.8), rgba(4,5,6,.4))', 0.5)).toBe(
      'linear-gradient(180deg, rgba(1, 2, 3, 0.4), rgba(4, 5, 6, 0.2))',
    )
    // Opaque triples, hex and percentages are not tint alphas.
    expect(scaleTintAlpha('rgb(12 14 20)', 0.5)).toBe('rgb(12 14 20)')
    expect(scaleTintAlpha('#fff', 0.5)).toBe('#fff')
    expect(scaleTintAlpha('rgba(0,0,0,.9)', 1)).toBe('rgba(0,0,0,.9)')
  })

  it('clamps to a valid alpha range', () => {
    expect(scaleTintAlpha('rgba(0,0,0,1)', 0.5)).toBe('rgba(0, 0, 0, 0.5)')
    expect(scaleTintAlpha('rgba(0,0,0,-1)', 0.5)).toBe('rgba(0, 0, 0, 0)')
  })
})

const FRAME =
  'linear-gradient(180deg, rgba(250,247,240,.55), rgba(242,236,225,.72)), var(--waw-wallpaper-image, none)'
const CHAT = 'linear-gradient(180deg, rgba(252,249,243,.78), rgba(246,240,230,.88))'

describe('delta tint over the frame wash', () => {
  it('adds only what the frame does not already wash', () => {
    const out = deltaTint(FRAME, CHAT)
    expect(out).toBe(
      'linear-gradient(180deg, rgba(252, 249, 243, 0.511), rgba(246, 240, 230, 0.571))',
    )
    // Composited over the frame this is the authored .78 / .88, not .94.
    const composite = (f: number, t: number) => 1 - (1 - f) * (1 - t)
    expect(composite(0.55, 0.511)).toBeCloseTo(0.78, 2)
    expect(composite(0.72, 0.571)).toBeCloseTo(0.88, 2)
  })

  it('never adds up to a wash lighter than the frame itself', () => {
    const lighter = 'linear-gradient(180deg, rgba(252,249,243,.40), rgba(246,240,230,.50))'
    expect(deltaTint(FRAME, lighter)).toBe(
      'linear-gradient(180deg, rgba(252, 249, 243, 0), rgba(246, 240, 230, 0))',
    )
  })

  it('finds the colour layer under a texture layer', () => {
    const stacked =
      'repeating-linear-gradient(0deg, rgba(0,0,0,.18) 0px, rgba(0,0,0,.18) 1px, rgba(0,0,0,0) 1px 3px), ' +
      'linear-gradient(180deg, rgba(3,10,7,.78), rgba(1,6,4,.90)), var(--waw-wallpaper-image, none)'
    expect(deltaTint(stacked, 'linear-gradient(180deg, rgba(3,10,7,.74), rgba(1,6,4,.88))')).toBe(
      'linear-gradient(180deg, rgba(3, 10, 7, 0), rgba(1, 6, 4, 0))',
    )
  })

  it('falls back to the tint as authored when the structure is unknown', () => {
    expect(deltaTint('var(--waw-wallpaper-image, none)', CHAT)).toBe(CHAT)
    expect(deltaTint(FRAME, 'radial-gradient(circle, #fff, #000)')).toBe(
      'radial-gradient(circle, #fff, #000)',
    )
  })
})

describe('theme sheets under a scrim', () => {
  const chatStop = (css: string) =>
    Number(
      /\.desk \.chat-page \{[^}]*?background-image: linear-gradient\(180deg, rgba\([^)]*,\s*([\d.]+)\)/.exec(
        css,
      )?.[1],
    )

  it('shows more photo as the scrim gets stronger and never doubles the wash', () => {
    const paper = themeById('paper')!
    const weak = chatStop(themeCss(paper, 'weak').chrome)
    const mid = chatStop(themeCss(paper, 'mid').chrome)
    const strong = chatStop(themeCss(paper, 'strong').chrome)
    expect(weak).toBeCloseTo(0.511, 3)
    expect(mid).toBeCloseTo(0.251, 3)
    expect(strong).toBe(0)
    expect(weak).toBeGreaterThan(mid)
    expect(mid).toBeGreaterThanOrEqual(strong)
  })

  it('leaves the sidebar and titlebar tints untouched', () => {
    const paper = themeById('paper')!
    const weak = themeCss(paper, 'weak').chrome
    const strong = themeCss(paper, 'strong').chrome
    const navOf = (css: string) => /\.desk \.nav \{[^}]*background-image: ([^;]+);/.exec(css)?.[1]
    expect(navOf(weak)).toBe(navOf(strong))
  })

  it('parses every shipped theme instead of silently falling back', () => {
    for (const theme of THEMES) {
      expect(deltaTint(theme.wallpaper.frame, theme.wallpaper.chat)).toMatch(
        /^linear-gradient\(180deg, /,
      )
    }
  })
})
