/**
 * Narrow terminals thin the chrome out instead of breaking it.
 *
 * Degradation is right-to-left in every row: the header drops clusters (agent
 * state → branch → runtime → clock → menu) and chips (right-most first), the
 * status bar drops its key hints (layout → reasoning → thinking → roster), and
 * a row with nothing left disappears entirely. The frame must stay exactly the
 * terminal height at every width — the budget is derived from the same plan the
 * header draws from, so a mismatch would show up as a lost input row.
 */
import { describe, expect, it } from 'vitest'
import { renderAtWidth } from './render-real.js'
import { App } from '../src/app.js'
import { planTopbar } from '../src/shell/topbar-layout.js'
import { initialState } from '../src/ui-state/reducer.js'
import type { Feed } from '../src/feed/feed.js'

const feed: Feed = {
  subscribe(cb) {
    cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
    cb({ type: 'block', block: { kind: 'text', text: 'hello' } })
    cb({ type: 'state', state: 'done' })
    return () => {}
  },
  run() {},
  respond() {},
  cancel() {},
  queue() {},
}

const ROWS = 20

/** Frame rows at `width`, plus a few derived slices the assertions need. */
async function frameAt(width: number) {
  const rows = await renderAtWidth(width, <App feed={feed} />, ROWS)
  const top = rows.findIndex((r) => r.startsWith('╭'))
  return {
    rows,
    header: rows.slice(0, Math.max(top, 0)),
    headerRows: Math.max(top, 0),
    status: rows.find((r) => r.includes('enter send') || r.includes('send')) ?? '',
    input: rows[rows.length - 1] ?? '',
  }
}

describe('chrome degrades right-to-left on a narrow terminal', () => {
  it('keeps every element at a wide width', async () => {
    const f = await frameAt(135)
    const header = f.header.join('\n')
    // No menu words at rest — the header is the merged status row only.
    expect(header).not.toContain('File')
    expect(header).toContain('◔')
    expect(header).toContain('◆')
    expect(header).toContain('✓ done')
    expect(header).toContain('◉ mm') // the last chip
    expect(f.status).toContain('ctrl+shift+l')
  })

  it('drops the header cells from the right as the width shrinks', async () => {
    expect((await frameAt(90)).header.join('\n')).not.toContain('◉ mm') // last chip gone
    expect((await frameAt(80)).header.join('\n')).not.toContain('◇') // model gone
    expect((await frameAt(60)).header.join('\n')).not.toContain('◎') // reasoning gone
    // No menu fallback any more: ctrl+m shows it, the resting header stays thin.
    expect((await frameAt(60)).header.join('\n')).not.toContain('File')
  })

  it('drops the chips from the right too', async () => {
    const wide = (await frameAt(135)).header.join('\n')
    const mid = (await frameAt(100)).header.join('\n')
    expect(wide).toContain('◉ mm')
    expect(mid).not.toContain('◉ mm')
    expect(mid).toContain('◎ off')
  })

  it('drops the status-bar hints from the right, keeping `enter send`', async () => {
    expect((await frameAt(80)).status).toContain('ctrl+shift+l')
    expect((await frameAt(50)).status).not.toContain('layout')
    expect((await frameAt(25)).status).toContain('enter send')
  })

  it('hides the header entirely at the narrowest widths', async () => {
    const f = await frameAt(30)
    expect(f.headerRows).toBe(0)
    // The body frame starts the frame; the prompt is still there to type into.
    expect(f.rows[0]!.startsWith('╭')).toBe(true)
    expect(f.input).toContain('❯')
  })

  for (const width of [135, 110, 100, 90, 80, 70, 60, 50, 40, 30, 25]) {
    it(`keeps the frame exactly the terminal height at ${width} columns`, async () => {
      const f = await frameAt(width)
      expect(f.rows).toHaveLength(ROWS)
      // The input row is the last one — a header row-count mistake would push it
      // off (always the first symptom of a budget/render mismatch).
      expect(f.input).toContain('❯')
      // And the footer sits right below the body frame.
      const bottom = f.rows.findIndex((r) => r.startsWith('╰'))
      expect(bottom).toBeGreaterThan(0)
      expect(f.rows[bottom + 1]).toContain('send')
    })
  }
})

describe('planTopbar', () => {
  it('plans everything when the size is unknown (pipe / harness)', () => {
    const plan = planTopbar(undefined, initialState())
    expect(plan.cells).toHaveLength(8) // clock · runtime · branch + 5 chips
    expect(plan.state).toBe('○ idle')
    expect(plan.rows).toBe(1)
  })

  it('counts rows exactly as the plan is shaped', () => {
    for (const columns of [200, 135, 100, 80, 60, 45, 40, 30, 12]) {
      const plan = planTopbar(columns, initialState())
      // One row with content, or none at all — the App reserves exactly this,
      // so an empty row would leave dead space above the body frame.
      const drawn = plan.cells.length > 0 || plan.state !== null
      expect(plan.rows).toBe(drawn ? 1 : 0)
    }
  })
})
