/**
 * Body viewport behaviour: your message on the right with a gap before it, and
 * scrolling that actually moves the visible window.
 *
 * Two layers, deliberately:
 *  - rendering (right alignment, the gap) on REAL frames via the custom-stdout
 *    renderer in `render-real.tsx`;
 *  - the viewport maths as a pure function (`fitStream` + the reducer's scroll
 *    action), which is what "paging does nothing" really came down to.
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { render } from 'ink-testing-library'
import { mountInWindow } from './render-real.js'
import { App } from '../src/app.js'
import { fitStream } from '../src/stream/Stream.js'
import { annotate, clipLines, lineWidthText } from '../src/stream/annotate.js'
import { StatusBar } from '../src/shell/StatusBar.js'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import type { Feed } from '../src/feed/feed.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const LINES = Array.from({ length: 60 }, (_, i) => `line-${String(i).padStart(2, '0')}`)

/** Two turns: a first question, a long answer, then a second question. */
const feed: Feed = {
  subscribe(cb) {
    cb({ type: 'block', block: { kind: 'user', text: '第一轮问题' } })
    cb({ type: 'block', block: { kind: 'open', label: 'agent' } })
    cb({ type: 'block', block: { kind: 'text', text: LINES.join('\n') } })
    cb({ type: 'block', block: { kind: 'close', label: 'done' } })
    cb({ type: 'block', block: { kind: 'user', text: '第二轮问题' } })
    cb({ type: 'state', state: 'done' })
    return () => {}
  },
  run() {},
  respond() {},
  cancel() {},
  queue() {},
}

describe('your message in the stream', () => {
  it('is right-aligned, past the middle of the row', async () => {
    const t = await mountInWindow(100, 20, createElement(App, { feed }))
    const row = t.rows().find((r) => r.includes('第二轮问题'))
    expect(row).toBeDefined()
    // The `❯` marker is pushed to the right edge, not hanging off column 2.
    expect(row!.indexOf('❯')).toBeGreaterThan(50)
    t.unmount()
  })

  it('leaves blank rows between the previous answer and the next message', async () => {
    const t = await mountInWindow(100, 20, createElement(App, { feed }))
    const rows = t.rows()
    const idx = rows.findIndex((r) => r.includes('第二轮问题'))
    expect(idx).toBeGreaterThan(2)
    // The two rows above the message carry no content of their own.
    for (const offset of [1, 2]) {
      const above = rows[idx - offset]!
      expect(above).not.toContain('line-')
      expect(above).not.toContain('done')
      expect(above).not.toContain('❯')
    }
    t.unmount()
  })

  it('keeps one row per line of a pasted block', async () => {
    const multi: Feed = {
      subscribe(cb) {
        cb({ type: 'block', block: { kind: 'user', text: '第一行\n第二行' } })
        cb({ type: 'state', state: 'done' })
        return () => {}
      },
      run() {},
      respond() {},
      cancel() {},
      queue() {},
    }
    const t = await mountInWindow(100, 20, createElement(App, { feed: multi }))
    const text = t.rows().join('\n')
    expect(text).toContain('第一行')
    expect(text).toContain('第二行')
    t.unmount()
  })
})

describe('the body viewport moves when scrolled', () => {
  const blocks: StreamBlock[] = [
    { kind: 'open', label: 'agent' },
    { kind: 'text', text: LINES.join('\n') },
    { kind: 'close', label: 'done' },
  ]

  /**
   * What the viewport actually shows: `fitStream` only reports how many rows to
   * clip at each edge — the text block itself is trimmed by the renderer — so
   * this mirrors the renderer's clipping to observe the real window.
   */
  const visible = (scroll: number): string => {
    const fit = fitStream(blocks, 14, scroll, 100)
    const out: string[] = []
    fit.blocks.forEach((b, i) => {
      if (b.kind !== 'text' || !b.text) return
      const lines = clipLines(
        annotate(b.text, 90),
        i === 0 ? fit.clipTop : 0,
        i === fit.blocks.length - 1 ? fit.clipBottom : 0,
      )
      out.push(...lines.map(lineWidthText))
    })
    return out.join(',')
  }

  it('shows the newest rows at offset 0, older rows as the offset grows', () => {
    const live = visible(0)
    expect(live).toContain('line-59')
    const back = visible(10)
    expect(back).not.toBe(live)
    // Scrolling back reveals rows that were above the fold.
    expect(back).toContain('line-49')
  })

  it('clamps past the top instead of rendering nothing', () => {
    const top = visible(Number.MAX_SAFE_INTEGER)
    expect(top).toContain('line-00')
    expect(top.length).toBeGreaterThan(0)
  })

  it('returns to the live tail at offset 0 (what `end` does)', () => {
    expect(visible(0)).toContain('line-59')
  })

  it('the reducer accumulates the scroll offset and clamps at the tail', () => {
    let s = initialState()
    s = appReducer(s, { type: 'scroll', delta: 12 })
    expect(s.scroll).toBe(12)
    s = appReducer(s, { type: 'scroll', delta: -5 })
    expect(s.scroll).toBe(7)
    s = appReducer(s, { type: 'scrollEdge', to: 'bottom' })
    expect(s.scroll).toBe(0)
  })
})

describe('the footer says where you are while browsing', () => {
  const footer = (scrollRows: number) => {
    const r = render(
      createElement(StatusBar, {
        agentState: 'done' as const,
        layoutMode: false,
        grabbing: false,
        palette: null,
        columns: 120,
        scrollRows,
      }),
    )
    return r.lastFrame() ?? ''
  }

  it('shows a history hint instead of the roster', () => {
    const browsing = footer(12)
    expect(browsing).toContain('history')
    expect(browsing).toContain('12')
    expect(browsing).toContain('back to live')
  })

  it('shows the normal roster at the live tail', () => {
    const live = footer(0)
    expect(live).not.toContain('history')
    expect(live).toContain('enter')
    expect(live).toContain('/new')
  })
})

/**
 * End-to-end through the REAL App: SGR mouse reports must reach the key router
 * and move the body viewport. This is the test the harness used to be unable to
 * run — its fake stdin never produced data, so keys silently went nowhere.
 */
describe('the mouse wheel scrolls the body', () => {
  const visible = (rows: string[]): string[] =>
    rows.filter((r) => /line-\d\d/.test(r)).map((r) => r.match(/line-\d\d/)![0])

  it('moves the window up, and back down to the tail', async () => {
    const t = await mountInWindow(100, 20, createElement(App, { feed }))
    const no = (row: string): number => Number(row.match(/\d\d/)![0])
    const atTail = visible(t.rows())
    expect(atTail.at(-1)).toBe('line-59')

    await t.send('\u001B[<64;10;5M') // wheel up: older content
    const upOne = visible(t.rows())
    expect(upOne).not.toEqual(atTail)
    // One notch = 3 lines of older content. (The window's CONTENT count varies —
    // leading gaps mix in — so only the first visible line is pinned.)
    expect(no(upOne[0]!)).toBeLessThan(no(atTail[0]!))
    // Nothing beyond the tail can appear, and the footer says where you are.
    expect(no(upOne.at(-1)!)).toBeLessThanOrEqual(59)
    expect(t.rows().join('\n')).toContain('history')

    await t.send('\u001B[<65;10;5M') // wheel down: back towards the tail
    await t.send('\u001B[<65;10;5M')
    expect(visible(t.rows())).toEqual(atTail)
    t.unmount()
  })

  it('a click is not a scroll', async () => {
    const t = await mountInWindow(100, 20, createElement(App, { feed }))
    const atTail = visible(t.rows())
    await t.send('\u001B[<0;10;5M') // left button press
    await t.send('\u001B[<0;10;5m') // release
    expect(visible(t.rows())).toEqual(atTail)
    // …and the report never typed itself into the prompt.
    expect(t.rows().join('\n')).not.toContain('[<0')
    t.unmount()
  })
})
