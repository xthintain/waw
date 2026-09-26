import { describe, expect, it } from 'vitest'
import { MIN_CENTER_COLS, PANE_DEFAULT_COLS, PANE_MIN_COLS, planPanes } from './plan-panes.js'
import type { LayoutState, PaneMeta } from '../isolated/layout-model.js'

const layout = (...panes: PaneMeta[]): LayoutState => ({
  panes,
  selected: null,
  dragging: null,
  dragPos: null,
})

describe('planPanes — dividing the row', () => {
  it('gives the center everything when nothing is docked', () => {
    // The no-pane case must be EXACTLY what `columns` was before panes existed:
    // every width-dependent path downstream (the row budget, `BODY_CHROME_COLS`,
    // the wrap) was calibrated against the full value.
    for (const c of [200, 120, 80, 40]) {
      expect(planPanes(c, layout()).centerColumns).toBe(c)
    }
    expect(planPanes(120, layout()).paneColumns).toEqual({})
  })

  it('charges a right pane its width, its gap and the activity rail', () => {
    const p = planPanes(124, layout({ id: 'tools', title: 'tools', edge: 'right' }))
    expect(p.paneColumns.tools).toBe(PANE_DEFAULT_COLS)
    // 124 − rail(2) − (pane 42 + gap 1)
    expect(p.centerColumns).toBe(124 - 2 - (PANE_DEFAULT_COLS + 1))
  })

  it('splits between left and right, both subtracted', () => {
    const p = planPanes(
      160,
      layout(
        { id: 'a', title: 'a', edge: 'left' },
        { id: 'b', title: 'b', edge: 'right', width: 30 },
      ),
    )
    expect(p.paneColumns).toEqual({ a: PANE_DEFAULT_COLS, b: 30 })
    // One rail for the row, one gap per pane.
    expect(p.centerColumns).toBe(160 - 2 - (PANE_DEFAULT_COLS + 1) - (30 + 1))
  })

  it('ignores a pane with no edge — that is the center, not a docked pane', () => {
    expect(planPanes(100, layout({ id: 'main', title: 'main' })).centerColumns).toBe(100)
  })

  it('honours a pane width but never lets one pane take more than half', () => {
    const wide = planPanes(200, layout({ id: 'tools', title: 'tools', edge: 'right', width: 150 }))
    expect(wide.paneColumns.tools).toBe(100)
    // And a tiny one is lifted to the floor rather than rendering as a sliver.
    const tiny = planPanes(200, layout({ id: 'tools', title: 'tools', edge: 'right', width: 4 }))
    expect(tiny.paneColumns.tools).toBe(PANE_MIN_COLS)
  })
})

describe('planPanes — the center wins when the terminal is narrow', () => {
  it('shrinks the pane before squeezing the center', () => {
    // At 90 columns the default 42 would leave the center 45 — fine. At 70 it
    // would leave 25, still above the floor, so the pane keeps its width and the
    // CENTER is what gives: the pane is fixed on purpose, the transcript is
    // flexible by nature.
    expect(
      planPanes(70, layout({ id: 'tools', title: 'tools', edge: 'right' })).paneColumns.tools,
    ).toBe(PANE_DEFAULT_COLS)
  })

  it('keeps the center at or above its floor, down to the degenerate case', () => {
    for (const c of [60, 50, 40, 30, 28]) {
      const p = planPanes(c, layout({ id: 'tools', title: 'tools', edge: 'right' }))
      expect(p.centerColumns).toBeGreaterThanOrEqual(MIN_CENTER_COLS)
    }
  })

  it('sheds the pane entirely rather than starving the center', () => {
    // 24 (pane floor) + 1 (gap) + 2 (rail) + 24 (center floor) = 51. Below that
    // there is no division that leaves a transcript, so there is no pane: the
    // transcript takes the row. This is what `tool-shelf.test.tsx` means by
    // "the layout sheds side panes as the terminal narrows".
    const at51 = planPanes(51, layout({ id: 'tools', title: 'tools', edge: 'right' }))
    expect(at51.paneColumns.tools).toBe(PANE_MIN_COLS)
    expect(at51.centerColumns).toBe(MIN_CENTER_COLS)
    for (const c of [50, 40, 30, 20]) {
      const p = planPanes(c, layout({ id: 'tools', title: 'tools', edge: 'right' }))
      expect(p.paneColumns).toEqual({})
      expect(p.centerColumns).toBe(c)
    }
  })

  it('never returns a negative or zero center — a row is at least one column', () => {
    for (const c of [0, 1, 2, 5, 10]) {
      for (const p of [
        planPanes(c, layout({ id: 'tools', title: 'tools', edge: 'right' })),
        planPanes(
          c,
          layout({ id: 'a', title: 'a', edge: 'left' }, { id: 'b', title: 'b', edge: 'right' }),
        ),
      ]) {
        expect(p.centerColumns).toBeGreaterThanOrEqual(1)
        for (const w of Object.values(p.paneColumns)) expect(w).toBeGreaterThan(0)
      }
    }
  })

  it('does not spend more than the row has, at any width or pane count', () => {
    // The invariant that matters: the parts never sum past the whole, so nothing
    // is drawn outside the row it belongs to.
    const cases: PaneMeta[][] = [
      [{ id: 'a', title: 'a', edge: 'right' }],
      [
        { id: 'a', title: 'a', edge: 'left' },
        { id: 'b', title: 'b', edge: 'right' },
      ],
      [
        { id: 'a', title: 'a', edge: 'left', width: 60 },
        { id: 'b', title: 'b', edge: 'right', width: 60 },
        { id: 'c', title: 'c', edge: 'right' },
      ],
    ]
    for (const panes of cases) {
      for (let c = 1; c <= 220; c += 7) {
        const p = planPanes(c, layout(...panes))
        const shown = Object.values(p.paneColumns)
        // The rail is drawn only when a pane survives the shed, so it is charged
        // only then. (Counting it unconditionally made the invariant fail at
        // widths where the planner had already shed every pane and was correct.)
        const spent =
          (shown.length > 0 ? 2 : 0) + shown.reduce((a, w) => a + w + 1, 0) + p.centerColumns
        expect(spent).toBeLessThanOrEqual(c)
      }
    }
  })
})
