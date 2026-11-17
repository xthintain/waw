/**
 * A docked pane and the center must divide the row, not overlap it.
 *
 * The bug these measure: `columns` (the WHOLE terminal) was handed to the center
 * column's content too, so with a right-docked pane the center laid itself out
 * at the full width — the welcome card's frame was painted across the pane's text
 * and the pane's own rows wrapped mid-token (`[loade` / `d]`). Both are measured
 * here at a real width through `mountInWindow`, because the arithmetic in
 * `planPanes` being right only matters if it reaches the screen.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { App } from '../src/app.js'
import { saveLayout } from '../src/store/layout-store.js'
import { PANE_DEFAULT_COLS, planPanes } from '../src/layout/plan-panes.js'
import { strWidth } from '../src/lib/ea-width.js'
import { mountInWindow } from './render-real.js'
import type { Feed } from '../src/feed/feed.js'
import type { AgentEvent } from '../src/feed/events.js'
import type { LayoutState } from '../src/isolated/layout-model.js'
import type { ToolEntry } from '../src/input/toolIndex.js'

const COLS = 124
const ROWS = 34
/** The card's copy line — unique to the welcome card, unlike the short wordmark. */
const HERO_COPY = 'a terminal AI agent'
/**
 * The shell draws its own frame around everything (columns 0 and COLS−1), so the
 * row the panes and the center divide is the INNER `COLS − 2`, and display
 * columns are counted from 1. `planPanes` keeps its border-inclusive unit on
 * purpose — `Stream` subtracts `BODY_CHROME_COLS` (which counts the 2 border
 * columns) from what it is handed — so the pane's first display column is:
 */
const PANE_START = 1 + (COLS - 2) - PANE_DEFAULT_COLS

const panes: LayoutState = {
  panes: [{ id: 'tools', title: 'tools', edge: 'right' }],
  selected: null,
  dragging: null,
  dragPos: null,
}

/** Long enough in CJK columns that a mis-sized row has to wrap somewhere. */
const inventory = (): ToolEntry[] => [
  { kind: 'tool', name: 'shell::exec', desc: '执行 pwsh 命令并返回 stdout', state: 'loaded' },
  { kind: 'tool', name: 'fs::read_file', desc: '读取文件内容', state: 'loaded' },
]

/**
 * A feed the test can push blocks into — the transcript has to GROW for the
 * "the panes do not move" assertions to mean anything.
 */
function liveFeed(): { feed: Feed; emit: (e: AgentEvent) => void } {
  let cb: (e: AgentEvent) => void = () => {}
  return {
    feed: {
      subscribe(f) {
        cb = f
        return () => {}
      },
      run() {},
      queue() {},
      respond() {},
      cancel() {},
      pluginServers: () => [],
      toolInventory: () => inventory(),
    },
    emit: (e) => cb(e),
  }
}

/** Row and display column of a pane's header, or null when it is not drawn. */
function paneSpot(rows: string[], title: string): { row: number; col: number } | null {
  const needle = `▐ ${title}`
  for (const [row, r] of rows.entries()) {
    const col = colOf(r, needle)
    if (col >= 0) return { row, col }
  }
  return null
}

function feed(): Feed {
  return {
    subscribe() {
      return () => {}
    },
    run() {},
    queue() {},
    respond() {},
    cancel() {},
    pluginServers: () => [],
    toolInventory: () => inventory(),
  }
}

/**
 * Display column where `needle` starts, or −1 when absent.
 *
 * Walks code POINTS and measures each with `strWidth`: these rows mix ASCII and
 * CJK, so a code-unit index would report the wrong column for everything after
 * the first wide glyph — which is exactly the region under test.
 */
function colOf(row: string, needle: string): number {
  const cps = [...row]
  let w = 0
  for (let i = 0; i < cps.length; i++) {
    if (cps.slice(i).join('').startsWith(needle)) return w
    w += strWidth(cps[i]!)
  }
  return -1
}

async function frameWithPane(width: number): Promise<{ rows: string[]; unmount: () => void }> {
  saveLayout({ chipOrder: [], panes: panes.panes })
  const t = await mountInWindow(width, ROWS, createElement(App, { feed: feed() }))
  // The inventory paints a moment after boot.
  const t0 = Date.now()
  while (Date.now() - t0 < 2000) {
    if (t.rows().join('\n').includes('shell::exec')) break
    await new Promise((r) => setTimeout(r, 10))
  }
  return { rows: t.rows(), unmount: t.unmount }
}

describe('a docked pane stays put while the transcript grows', () => {
  it('keeps the pane at the same row and column as blocks stream in', async () => {
    saveLayout({ chipOrder: [], panes: panes.panes })
    const { feed: live, emit } = liveFeed()
    const t = await mountInWindow(COLS, ROWS, createElement(App, { feed: live }))
    try {
      // Wait for the docked inventory to paint before sampling its spot.
      const t0 = Date.now()
      while (Date.now() - t0 < 2000) {
        if (paneSpot(t.rows(), 'tools')) break
        await new Promise((r) => setTimeout(r, 10))
      }
      const before = paneSpot(t.rows(), 'tools')
      expect(before, `no pane at boot:\n${t.rows().join('\n')}`).not.toBeNull()

      emit({ type: 'state', state: 'run' })
      emit({ type: 'block', block: { kind: 'open', label: 'agent' } })
      for (let i = 0; i < 30; i++) {
        // Long enough to wrap: the pane used to be pushed right by any line
        // wider than the column the plan had given the center.
        emit({ type: 'block', block: { kind: 'text', text: `word${i} `.repeat(6) } })
        await new Promise((r) => setTimeout(r, 8))
        const now = paneSpot(t.rows(), 'tools')
        expect(now, `pane vanished after ${i + 1} blocks:\n${t.rows().join('\n')}`).not.toBeNull()
        expect(now, `pane moved after ${i + 1} blocks`).toEqual(before)
        // The frame must also stay inside the terminal — the old bug pushed rows
        // to 121 columns in a 120-column window.
        for (const r of t.rows()) expect(strWidth(r), r).toBeLessThanOrEqual(COLS)
      }
    } finally {
      t.unmount()
    }
  })
})

describe('a docked pane and the center divide the row', () => {
  it('puts the pane exactly where the plan says, with its rows inside it', async () => {
    const { rows, unmount } = await frameWithPane(COLS)
    unmount()
    const plan = planPanes(COLS, panes)
    expect(plan.paneColumns.tools).toBe(PANE_DEFAULT_COLS)

    const header = rows.find((r) => r.includes('▐ tools'))
    expect(header, `no pane header in:\n${rows.join('\n')}`).toBeDefined()
    expect(colOf(header!, '▐ tools')).toBe(PANE_START)

    // The pane's content lives in the pane's columns, not clipped across them.
    const toolRow = rows.find((r) => r.includes('shell::exec'))
    expect(colOf(toolRow!, 'shell::exec')).toBeGreaterThanOrEqual(PANE_START)
    // And the row is not cut mid-token — the `[loade` / `d]` split of the report.
    const frame = rows.join('\n')
    expect(frame).toContain('[loaded]')
    expect(frame).not.toContain('[loade\n')
    expect(frame).not.toContain('[loade ')
    // Nothing is wider than the terminal: an overflow would wrap and produce a
    // row longer than the frame it lives in.
    for (const r of rows) expect(strWidth(r), r).toBeLessThanOrEqual(COLS)
  })

  it('keeps the welcome card inside the center column', async () => {
    const { rows, unmount } = await frameWithPane(COLS)
    unmount()
    // The shell's own frame has corners too; the card is the one NOT at column 0.
    const top = rows.find((r) => r.includes('╭') && colOf(r, '╭') > 1)
    expect(top, `no card border in:\n${rows.join('\n')}`).toBeDefined()
    // The card's right corner must not reach the pane's column — the report was
    // this frame drawn over the pane's text.
    const rightCorner = colOf(top!, '╮')
    expect(rightCorner).toBeGreaterThan(1)
    expect(rightCorner).toBeLessThan(PANE_START)
    const hero = rows.find((r) => r.includes(HERO_COPY))
    if (hero) expect(colOf(hero, HERO_COPY)).toBeLessThan(PANE_START)
  })

  it('sheds the pane, and the card takes the width, when the row cannot hold both', async () => {
    // 24 (pane floor) + 1 + 2 + 24 (center floor) = 51 columns are needed for
    // both; below that the plan sheds and the pane must actually disappear
    // rather than be squeezed into a column it was not given.
    const narrow = 50
    const { rows, unmount } = await frameWithPane(narrow)
    unmount()
    const frame = rows.join('\n')
    expect(planPanes(narrow, panes).paneColumns).toEqual({})
    expect(frame).not.toContain('▐ tools')
    expect(frame).not.toContain('◈')
    // The card is still whole — nothing was drawn off the row.
    expect(frame).toContain('╭')
    expect(frame).toContain('╮')
  })
})
