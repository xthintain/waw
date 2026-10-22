/**
 * TopBar's single status row must span the whole terminal width.
 *
 * The testing harness lays out at a hardcoded 100 columns, and Ink's Box
 * defaults to `align-items: flex-start` — so a row that forgot `width="100%"`
 * still looks fine in the harness while leaving a dead right margin on a real
 * wide terminal. These cases render at REAL widths with a custom stdout.
 *
 * The header is ONE merged row (menu labels only while focused): left group
 * `clock │ runtime │ branch`, right group of chips, the agent-state pill
 * anchored at the far right, `│` between everything.
 */
import { createElement as h } from 'react'
import { describe, expect, it } from 'vitest'
import { mountInWindow } from './render-real.js'
import { TopBar } from '../src/shell/TopBar.js'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { menus } from '../src/shell/menu.js'

const endOf = (r: string): number => r.replace(/\s+$/, '').length

async function renderAt(width: number, state = initialState()): Promise<string[]> {
  const t = await mountInWindow(
    width,
    8,
    h(TopBar, { state, closePlugin: () => {}, columns: width }),
  )
  const rows = t.rows().filter((r) => r.trim().length > 0)
  t.unmount()
  return rows
}

describe('TopBar — one merged status row', () => {
  it('spans the full width at 135 columns, pill on the right edge', async () => {
    const rows = await renderAt(135)
    expect(rows).toHaveLength(1)
    // Left group starts at the margin, agent-state pill reaches the right one.
    expect(rows[0]!.trimStart().startsWith('◷')).toBe(true)
    expect(endOf(rows[0]!)).toBeGreaterThanOrEqual(135 - 3)
    // Table lines between the cells, and no menu words at rest.
    expect(rows[0]).toContain('│')
    expect(rows[0]).not.toContain('File')
    expect(rows[0]).not.toContain('Agent Help')
  })

  it('degrades from the right: 120 drops mm, 100 keeps the core five', async () => {
    const w120 = await renderAt(120)
    expect(w120).toHaveLength(1)
    expect(w120[0]).not.toContain('◉ mm')

    const w100 = await renderAt(100)
    expect(w100).toHaveLength(1)
    expect(w100[0]).toContain('⚡ off')
    expect(w100[0]).not.toContain('◉ mm')
  })

  it('keeps one row at 80 columns — narrow thins out instead of folding', async () => {
    const rows = await renderAt(80)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/idle|done|running/)
  })

  it('menu mode replaces the row and adds one row per submenu item', async () => {
    const focused = appReducer(initialState(), { type: 'menuNav', dir: 1 })
    const rows = await renderAt(100, focused)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('File')

    const open = appReducer(focused, { type: 'menuOpen' })
    const openRows = await renderAt(100, open)
    expect(openRows).toHaveLength(1 + menus[0]!.items.length)
  })
})
