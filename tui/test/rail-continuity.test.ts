/**
 * The turn spine must not stop at the viewport's top edge.
 *
 * `fitStream` slices the transcript before the renderer sees it. A scan over
 * the sliced list alone starts at turn depth 0, so in a short terminal a tall
 * turn lost its rail and its indent on everything below the cut — the frame
 * showed bare lines hanging off the left margin (seen at 60×20 and 40×12).
 * These pin the windowed scan against the full-list scan it must equal.
 */
import { describe, expect, it } from 'vitest'
import { fitStream, railBaseAt, scanRails } from '../src/stream/Stream.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const open: StreamBlock = { kind: 'open', label: 'agent' }
const text = (s: string): StreamBlock => ({ kind: 'text', text: s })
const close: StreamBlock = { kind: 'close', label: 'done' }

const turn: StreamBlock[] = [
  { kind: 'user', text: '问一句' },
  open,
  text('第一段很长的回答，会在窗口上方被切掉'),
  { kind: 'meta', text: '上游未流式' },
  text('第二段回答'),
  { kind: 'tool', name: 'misc::echo', status: 'done' },
  close,
]

describe('railBaseAt', () => {
  it('counts an open above the window as depth, not as a missing turn', () => {
    const base = railBaseAt(turn, 3)
    expect(base.depth).toBe(1)
    expect(base.lastOpen).toBe(1)
    expect(base.startIndex).toBe(3)
  })

  it('is empty at the start of the list', () => {
    expect(railBaseAt(turn, 0)).toEqual({ depth: 0, lastOpen: -1, startIndex: 0 })
  })
})

describe('a window starting mid-turn', () => {
  const start = 3
  const windowed = turn.slice(start)
  const marks = scanRails(windowed, false, railBaseAt(turn, start))

  it('keeps the rail and the indent inside the turn', () => {
    // meta, text, tool, close — the meta is a system line, everything else is
    // inside the turn whose `open` sits above the window.
    expect(marks.map((m) => m.rail)).toEqual([false, true, true, true])
  })

  it('matches the marks the same blocks get in the full list', () => {
    // The windowed scan and the full scan must agree row for row; a mismatch is
    // exactly the clipped spine this helper exists to prevent.
    const full = scanRails(turn, false)
    expect(marks).toEqual(full.slice(start))
  })

  it('keeps the running turn accented even when its open is above the fold', () => {
    const running = [...turn]
    const base = railBaseAt(running, 4)
    const marksInRun = scanRails(running.slice(4), true, base)
    expect(marksInRun.every((m) => !m.rail || m.active)).toBe(true)
  })
})

describe('fitStream hands the renderer a window it can scan with railBaseAt', () => {
  it('the first visible block still reads as inside the turn', () => {
    // A two-row band over the turn above starts below the open line.
    const fit = fitStream(turn, 2, 0, 40)
    expect(fit.firstIndex).toBeGreaterThan(1)
    const base = railBaseAt(turn, fit.firstIndex)
    const marks = scanRails(fit.blocks, false, base)
    const firstInside = fit.blocks.findIndex((b) => b.kind !== 'meta')
    if (firstInside >= 0) expect(marks[firstInside]!.rail).toBe(true)
  })
})
