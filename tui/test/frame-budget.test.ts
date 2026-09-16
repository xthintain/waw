/**
 * An open approval gate must fit inside the frame.
 *
 * The gate is rendered in the pinned footer, but the frame's height budget never
 * accounted for it: with the body already sized to fill the terminal, adding the
 * gate pushed the INPUT ROW past the bottom of the frame. On a real terminal the
 * prompt spilled below the status bar and the key hints were never painted at
 * all — the one prompt that guards a destructive command told the user nothing
 * about how to answer it.
 *
 * These pin the budget arithmetic, which is the part that must not drift: the
 * App reserves rows from the same numbers the frame is built from.
 */
import { describe, expect, it } from 'vitest'
import { pinnedRows, styledPinnedRows, hitlRows } from '../src/layout/frame-budget.js'

describe('pinnedRows — what the footer costs', () => {
  it('counts the header, status bar and input when nothing else is open', () => {
    // header 1 + status 1 + input 1
    expect(pinnedRows({ headerRows: 1, palette: false, hitl: null })).toBe(3)
  })

  it('counts the palette dropdown when open', () => {
    expect(pinnedRows({ headerRows: 1, palette: true, hitl: null })).toBe(3 + 9)
  })

  it('counts the approval gate rows — the bug this file pins', () => {
    const hitl = { prompt: 'Run it anyway?' }
    // The gate draws the prompt, the command, and the key-hint line.
    expect(pinnedRows({ headerRows: 1, palette: false, hitl })).toBe(3 + hitlRows(hitl))
  })

  it('grows with a multi-line prompt instead of assuming one row', () => {
    // The gate's prompt embeds the command after a blank line, so a real prompt
    // is several lines. Assuming one row is how the input gets pushed off.
    const one = pinnedRows({ headerRows: 1, palette: false, hitl: { prompt: 'x' } })
    const many = pinnedRows({
      headerRows: 1,
      palette: false,
      hitl: { prompt: 'x\n\ndel /s /q x', command: 'del /s /q x' },
    })
    expect(many).toBeGreaterThan(one)
  })

  it('follows the header when it is taller (menu open)', () => {
    expect(pinnedRows({ headerRows: 3, palette: false, hitl: null })).toBe(5)
  })
})

describe('styledPinnedRows — the frame chrome the App reserves', () => {
  it('matches the arithmetic the App used before the gate was counted', () => {
    // The original was `topbarRows + 2 + 2 + (palette ? 9 : 0)`; that must not
    // change for the no-gate case, or every existing frame shifts a row.
    expect(styledPinnedRows({ headerRows: 1, palette: false, hitl: null })).toBe(1 + 2 + 2)
    expect(styledPinnedRows({ headerRows: 1, palette: true, hitl: null })).toBe(1 + 2 + 2 + 9)
  })

  it('accounts for the gate so the input row cannot be pushed out', () => {
    const bare = styledPinnedRows({ headerRows: 1, palette: false, hitl: null })
    const gate = styledPinnedRows({
      headerRows: 1,
      palette: false,
      hitl: { prompt: 'p' },
    })
    expect(gate).toBeGreaterThan(bare)
    // The gate's own rows must be exactly what it draws.
    expect(gate - bare).toBe(hitlRows({ prompt: 'p' }))
  })
})
