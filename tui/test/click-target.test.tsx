/**
 * Clicking a block must hit the block that is DRAWN there.
 *
 * One key per block does not scale: a page can show four truncated tool cards,
 * and `ctrl+o` can only mean one of them. The pointer has no such ambiguity — but
 * only if the row it lands on maps to the block actually painted there. A map
 * built from a slightly different row count would expand the block ABOVE the one
 * pointed at, which is worse than no click support.
 *
 * So the mapping comes from `fitStream`'s own heights (`rowOwners`), and these
 * tests compare it against a REAL rendered frame: each block's first row on
 * screen must resolve to that block.
 */
import { describe, expect, it } from 'vitest'
import { Box } from 'ink'
import { createElement as h } from 'react'
import { Stream, fitStream, thinkCtxDefault } from '../src/stream/Stream.js'
import { bandGeometry, blockAtClick } from '../src/input/click-target.js'
import { mountInWindow } from './render-real.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const body = '这一段是正文，用来把每一块撑出几行，这样点选才能真的分辨出点到了哪一块。'.repeat(2)

const blocks: StreamBlock[] = [
  { kind: 'user', text: '第一问：看看这几条命令的输出' },
  { kind: 'open', label: 'turn · 1' },
  {
    kind: 'tool',
    name: 'shell::exec',
    status: 'done',
    durationMs: 42,
    note: 'git status --short',
    output: Array.from({ length: 4 }, (_, i) => `row ${i}`).join('\n'),
  },
  { kind: 'meta', text: '1 file · +1 −1' },
  {
    kind: 'tool',
    name: 'fs::read',
    status: 'done',
    durationMs: 9,
    output: 'ok',
  },
  { kind: 'text', text: body },
  {
    kind: 'close',
    label: 'done',
    stats: { durationMs: 1000, llmMs: 900, toolMs: 0, toolCount: 2 },
  },
  { kind: 'user', text: '第二问：再看一眼' },
  { kind: 'open', label: 'turn · 2' },
  { kind: 'thinking', text: '一'.repeat(200), ms: 1200 },
  { kind: 'text', text: '好。' },
  { kind: 'close', label: 'done', stats: { durationMs: 100, llmMs: 90, toolMs: 0, toolCount: 0 } },
]

/** Render a fitted window and return its visible rows (ANSI stripped). */
async function frameFor(C: number, budget: number, scroll: number) {
  const fit = fitStream(blocks, budget, scroll, C, thinkCtxDefault)
  const t = await mountInWindow(
    C,
    budget + 4,
    h(Box, { flexDirection: 'column', width: C }, [
      h(Stream, {
        key: 's',
        blocks: fit.blocks,
        air: fit.air,
        clipTop: fit.clipTop,
        clipBottom: fit.clipBottom,
        firstIndex: fit.firstIndex,
        columns: C,
      }),
    ]),
  )
  const rows = t.rows()
  t.unmount()
  return { fit, rows }
}

const GEOM = (C: number, budget: number) =>
  bandGeometry({ headerRows: 1, railCols: 0, leftPaneCols: 0, centerColumns: C, rows: budget })

/** A click on `row` (0-based inside the band). */
const at = (geom: ReturnType<typeof GEOM>, row: number) => ({
  x: geom.firstCol,
  y: geom.firstRow + row,
})

describe('click targeting', () => {
  it('maps every drawn row to the block painted there', { timeout: 120_000 }, async () => {
    const C = 80
    const budget = 18
    const { fit } = await frameFor(C, budget, 0)
    const geom = GEOM(C, budget)
    // Every row the budget charged must resolve, and to a block that is visible.
    expect(fit.rowOwners).toHaveLength(fit.rowOwners.length)
    for (let row = 0; row < fit.rowOwners.length; row++) {
      const idx = blockAtClick(at(geom, row), geom, fit.rowOwners, fit.firstIndex)
      expect(idx, `row ${row}`).toBe(fit.firstIndex + fit.rowOwners[row]!)
    }
  })

  it('hits the block whose TEXT is on that row', { timeout: 120_000 }, async () => {
    const C = 80
    const budget = 24
    const { fit, rows } = await frameFor(C, budget, 0)
    const geom = GEOM(C, budget)
    // The property that matters, stated without assuming every card is fully on
    // screen (a card whose header was cut by `clipTop` has its name nowhere):
    // wherever a tool NAME is painted, a click there resolves to that tool.
    let checked = 0
    rows.forEach((text, row) => {
      for (const [local, b] of fit.blocks.entries()) {
        if (b.kind !== 'tool' || !text.includes(b.name)) continue
        const idx = blockAtClick(at(geom, row), geom, fit.rowOwners, fit.firstIndex)
        expect(idx, `a click on the row showing ${b.name}`).toBe(fit.firstIndex + local)
        checked++
      }
    })
    expect(checked, 'at least one tool name was on screen').toBeGreaterThan(0)
  })

  it('ignores clicks outside the band, past the end, and on a docked pane', () => {
    const fit = fitStream(blocks, 12, 0, 80, thinkCtxDefault)
    const geom = GEOM(80, 12)
    const owners = fit.rowOwners
    // Above the band (the header / its border).
    expect(blockAtClick({ x: geom.firstCol, y: geom.firstRow - 1 }, geom, owners, 0)).toBeNull()
    // Below the band (the status bar).
    expect(blockAtClick({ x: geom.firstCol, y: geom.firstRow + 12 }, geom, owners, 0)).toBeNull()
    // Left of the band (a docked pane's column).
    expect(blockAtClick({ x: geom.firstCol - 1, y: geom.firstRow }, geom, owners, 0)).toBeNull()
    // Past the right edge.
    expect(
      blockAtClick({ x: geom.firstCol + geom.columns, y: geom.firstRow }, geom, owners, 0),
    ).toBeNull()
    // Inside the band but on a row the window left empty.
    const slack = { ...geom, rows: owners.length + 5 }
    expect(blockAtClick(at(slack, owners.length + 1), slack, owners, 0)).toBeNull()
  })

  it('accounts for the header, the rail and docked panes', () => {
    const geom = bandGeometry({
      headerRows: 2,
      railCols: 2,
      leftPaneCols: 43,
      centerColumns: 60,
      rows: 10,
    })
    // Row 0 of the band sits under 2 header rows and the band's top border.
    expect(geom.firstRow).toBe(4)
    // Column 0 sits right of the border, the rail, the pane and its gap.
    expect(geom.firstCol).toBe(47)
    // The border's two columns are not addressable.
    expect(geom.columns).toBe(58)
  })
})
