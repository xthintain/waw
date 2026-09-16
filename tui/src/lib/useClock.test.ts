import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { Text } from 'ink'
import { render } from 'ink-testing-library'
import { fmtClock } from './format.js'
import {
  CLOCK_ALIGN_MS,
  CLOCK_TICK_MS,
  clockValue,
  startClock,
  tickClock,
  useClock,
} from './useClock.js'

describe('counted clock (pure)', () => {
  it('advances one second per tick by counting, leaving the anchor untouched', () => {
    let s = startClock(1_000_000)
    for (let i = 0; i < 5; i++) {
      const step = tickClock(s)
      expect(step.due).toBe(false)
      s = step.state
    }
    expect(s.ticks).toBe(5)
    expect(s.base).toBe(1_000_000) // the system reading is NOT re-taken
    expect(clockValue(s)).toBe(1_000_000 + 5 * CLOCK_TICK_MS)
  })

  it('asks for a fresh reading only when the anchor ages out (hourly)', () => {
    const ticksPerAlign = CLOCK_ALIGN_MS / CLOCK_TICK_MS
    let s = startClock(0)
    for (let i = 1; i < ticksPerAlign; i++) {
      const step = tickClock(s)
      expect(step.due).toBe(false)
      s = step.state
    }
    expect(s.ticks).toBe(ticksPerAlign - 1)
    // Exactly the last tick of the hour triggers the re-alignment.
    expect(tickClock(s).due).toBe(true)
  })
})

/** Renders the header clock exactly as the TopBar does. */
function Probe() {
  const { now } = useClock(0, null)
  return h(Text, null, fmtClock(new Date(now)))
}

describe('useClock counts instead of polling', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reads the system clock at startup, then only once the hour is up', async () => {
    vi.useFakeTimers()
    const reading = 1_760_000_000_000
    const reads = { n: 0 }
    vi.spyOn(Date, 'now').mockImplementation(() => {
      reads.n += 1
      return reading
    })

    const { lastFrame, unmount } = render(h(Probe))
    const atMount = lastFrame()
    const afterMount = reads.n

    // Ten seconds of display: ten counted ticks, zero extra system reads.
    await act(async () => {
      vi.advanceTimersByTime(10 * CLOCK_TICK_MS)
    })
    const afterTen = reads.n
    const tenSecondsLater = lastFrame()

    // The hour boundary is the ONLY other read.
    await act(async () => {
      vi.advanceTimersByTime(CLOCK_ALIGN_MS)
    })
    const afterHour = reads.n
    unmount()

    // Startup: exactly one reading, reused as the anchor (no second read).
    expect(afterMount).toBe(1)
    // 10 ticks cost no reads at all — this is the whole point of counting.
    expect(afterTen).toBe(afterMount)
    // …and one more read when the anchor ages out.
    expect(afterHour).toBe(afterTen + 1)
    // The display still advanced: counting is not freezing.
    expect(atMount).not.toBe(tenSecondsLater)
  })
})
