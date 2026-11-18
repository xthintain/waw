/**
 * The scroll window must fit the band, and a step must move it.
 *
 * Defects found here, all measured before being fixed:
 *
 *  1. THE WINDOW OVERFLOWED ITS BAND. `fitStream`'s end loop walked blocks from
 *     `start` comparing the running total against `bottom` — but `bottom` is
 *     measured from the TOP OF THE CONTENT while the running total started at
 *     `start`. At scroll 0 the two frames coincide (the window begins at the block
 *     that reaches `total - budget`) and at the top they coincide again (`start` is
 *     0), so both resting states looked right; in between the loop could not stop
 *     where it should — 14 rows drawn into an 11-row band. Over-full is the worse
 *     direction: the frame grows past the pinned footer and the terminal keeps the
 *     rows nobody overwrote, which is the merged text the user saw.
 *  2. THE OFFSET WAS CLAMPED FOR DRAWING ONLY. `state.scroll` kept growing past the
 *     real maximum, so scrolling down from the top spent a step or two coming back
 *     under it before the view moved.
 *  3. A LINE STRADDLING EITHER EDGE IS DROPPED WHOLE — Ink cannot split one. That
 *     is deliberate and stays; the tests below allow the resulting slack (bounded)
 *     while forbidding overflow.
 */
import { describe, expect, it } from 'vitest'
import { blockRowHeights, fitStream, thinkCtxDefault } from '../src/stream/Stream.js'
import { STREAM_AIR, airBefore } from '../src/stream/rhythm.js'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import { WHEEL_STEP } from '../src/lib/mouse.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const C = 80
const para = (i: number): StreamBlock => ({ kind: 'text', text: `L${i}` })
/** A paragraph that wraps to two rows at this width, so heights are uneven. */
const wrap = (i: number): StreamBlock => ({ kind: 'text', text: `W${i} ${'x'.repeat(C)}` })

/** 16 blocks of 1 and 2 rows: 20 rows of content. */
const blocks: StreamBlock[] = Array.from({ length: 16 }, (_, i) =>
  i % 4 === 1 ? wrap(i) : para(i),
)
const H = blocks.map((b, i) => blockRowHeights(b, i, C, thinkCtxDefault))
/** Air above each block, as `fitStream` charges it (rhythm.ts). */
const AIR = blocks.map((b, i) => airBefore(blocks[i - 1], b))
/** Per-block heights INCLUDING their air: the rows the budget actually counts. */
const FULL = H.map((ls, i) => [...Array.from({ length: AIR[i] ?? 0 }, () => 1), ...ls])
const TOTAL = FULL.reduce((a, ls) => a + ls.reduce((x, y) => x + y, 0), 0)
const rows = (ls: number[]) => ls.reduce((a, c) => a + c, 0)
/** Absolute row where each block starts. */
const START_ROW = FULL.map((_, i) => FULL.slice(0, i).reduce((a, ls) => a + rows(ls), 0))
/** The tallest thing a clip can be forced to drop whole. */
const MAX_LINE = Math.max(...FULL.map((ls) => Math.max(...ls)))

/** What the window would DRAW, in rows, at a given scroll offset. */
function draw(budget: number, scroll: number) {
  const { blocks: vis, clipTop, clipBottom } = fitStream(blocks, budget, scroll, C, thinkCtxDefault)
  const first = blocks.indexOf(vis[0]!)
  const last = first + vis.length - 1
  const drawn =
    rows(FULL[first]!.slice(clipTop)) +
    FULL.slice(first + 1, last).reduce((a, ls) => a + rows(ls), 0) +
    (last > first ? rows(FULL[last]!.slice(0, FULL[last]!.length - clipBottom)) : 0)
  return { drawn, topRow: START_ROW[first]! }
}

describe('the scroll window fits the band', () => {
  const budget = 11

  it('has enough content for the test to mean anything', () => {
    expect(TOTAL).toBeGreaterThan(budget * 1.5)
  })

  it('never draws more rows than the band holds', () => {
    // The defect: 12 rows in an 11-row band at scroll 1, 14 at scroll 3.
    for (let scroll = 0; scroll <= TOTAL; scroll++) {
      expect(draw(budget, scroll).drawn, `scroll=${scroll}`).toBeLessThanOrEqual(budget)
    }
  })

  it('fills the band, short only by the lines it cannot split', () => {
    const slack = (MAX_LINE - 1) * 2
    for (let scroll = 0; scroll <= TOTAL; scroll++) {
      const { drawn, topRow } = draw(budget, scroll)
      const want = Math.min(budget, TOTAL - topRow)
      expect(drawn, `scroll=${scroll} topRow=${topRow}`).toBeLessThanOrEqual(want)
      expect(drawn, `scroll=${scroll} topRow=${topRow}`).toBeGreaterThanOrEqual(want - slack)
    }
  })

  it('moves with every step, in the right direction, without overshooting', () => {
    for (let scroll = 0; scroll + WHEEL_STEP <= TOTAL; scroll += WHEEL_STEP) {
      const a = draw(budget, scroll).topRow
      const b = draw(budget, scroll + WHEEL_STEP).topRow
      if (a === 0) break // at the oldest row: nothing above left to reveal
      const moved = a - b
      expect(moved, `scroll ${scroll} → ${scroll + WHEEL_STEP}`).toBeGreaterThan(0)
      expect(moved).toBeLessThanOrEqual(WHEEL_STEP + MAX_LINE - 1)
    }
  })

  it('lands exactly at the oldest row when the offset runs past the top', () => {
    const beyond = draw(budget, TOTAL * 4)
    expect(beyond.topRow).toBe(0)
    expect(beyond.drawn).toBe(budget)
  })
})

describe('a step back from the top responds immediately', () => {
  // The clamp has to hold in the REDUCER, which owns the offset; `fitStream` only
  // clamps what it draws, so calling it with a huge number proves nothing.
  const budget = 8
  const short = blocks.slice(0, 12)
  const total = short.reduce(
    (a, b, i) => a + AIR[i]! + rows(blockRowHeights(b, i, C, thinkCtxDefault)),
    0,
  )
  const maxScroll = total - budget

  const limited = () => appReducer(initialState(), { type: 'setScrollLimit', max: maxScroll })
  const firstTextAt = (scroll: number) => {
    const { blocks: vis } = fitStream(short, budget, scroll, C, thinkCtxDefault)
    const b = vis[0]
    return b && b.kind === 'text' ? b.text.slice(0, 4) : '?'
  }

  it('keeps the stored offset on the last row, however far the wheel goes', () => {
    let s = limited()
    for (let i = 0; i < 20; i++) s = appReducer(s, { type: 'scroll', delta: WHEEL_STEP })
    expect(s.scroll).toBe(maxScroll)
  })

  it('jumps to that last row, not past it', () => {
    expect(appReducer(limited(), { type: 'scrollEdge', to: 'top' }).scroll).toBe(maxScroll)
  })

  it('moves on the FIRST step back down', () => {
    // The defect: the offset was a huge sentinel, so a step down (or two) went on
    // bringing it back under the maximum before the view moved at all.
    const atTop = appReducer(limited(), { type: 'scrollEdge', to: 'top' })
    const down = appReducer(atTop, { type: 'scroll', delta: -WHEEL_STEP })
    expect(down.scroll).toBe(maxScroll - WHEEL_STEP)
  })

  it('and that step really reveals a different row', () => {
    const atTop = appReducer(limited(), { type: 'scrollEdge', to: 'top' })
    const down = appReducer(atTop, { type: 'scroll', delta: -WHEEL_STEP })
    expect(firstTextAt(down.scroll)).not.toBe(firstTextAt(atTop.scroll))
  })

  it('re-clamps when the window grows and the offset no longer fits', () => {
    // Content can shrink (a session switch, a cleared run) and the report arrives
    // after the fact, so the stored offset has to follow it down.
    const s = appReducer(limited(), { type: 'scroll', delta: 5 })
    const shrunk = appReducer(s, { type: 'setScrollLimit', max: 2 })
    expect(shrunk.scroll).toBe(2)
  })
})

describe('the turn break belongs to the window, not the renderer', () => {
  // The defect this shape removed: the renderer used to derive the gap from a
  // block's index in the SLICED array, so scrolling a user line to the top made
  // it look like the first block and the two rows the budget charged vanished.
  // Now `fitStream` returns the numbers with the slice; nothing is guessed.
  const convo: StreamBlock[] = [
    { kind: 'text', text: 'answer zero ' },
    { kind: 'user', text: 'first question' },
    { kind: 'text', text: 'answer one ' },
    { kind: 'user', text: 'second question' },
    { kind: 'text', text: 'answer two ' },
    { kind: 'user', text: 'third question' },
    { kind: 'text', text: 'answer three' },
  ]

  it('charges three rows above each user turn, and none above the first block', () => {
    const r = fitStream(convo, 999, 0, C, thinkCtxDefault)
    expect(r.air[0]).toBe(0)
    convo.forEach((b, i) => {
      if (b.kind === 'user') expect(r.air[i], `block ${i}`).toBe(STREAM_AIR.turn)
    })
  })

  it('keeps the full break when a user turn tops the window', () => {
    let saw = false
    for (let scroll = 0; scroll <= 24; scroll++) {
      const r = fitStream(convo, 8, scroll, C, thinkCtxDefault)
      if (r.blocks[0]?.kind === 'user' && r.firstIndex > 0) {
        saw = true
        expect(r.air[0], `scroll=${scroll}`).toBe(STREAM_AIR.turn)
      }
    }
    expect(saw).toBe(true)
  })

  it('returns one air count per visible block, in order', () => {
    for (let scroll = 0; scroll <= 24; scroll++) {
      const r = fitStream(convo, 8, scroll, C, thinkCtxDefault)
      expect(r.air).toHaveLength(r.blocks.length)
    }
  })

  it('reports the original index of the first visible block', () => {
    const budget = 8
    for (let scroll = 0; scroll <= 24; scroll++) {
      const r = fitStream(convo, budget, scroll, C, thinkCtxDefault)
      expect(convo[r.firstIndex]).toBe(r.blocks[0])
    }
  })
})
