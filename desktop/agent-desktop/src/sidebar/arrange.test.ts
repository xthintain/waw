import { describe, expect, it } from 'vitest'
import { formatExactWhen, formatWhen } from './arrange'

/** Local wall-clock helper, so the cases read the same in any timezone. */
function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime()
}

describe('formatWhen', () => {
  const now = at(2026, 11, 5, 12, 0)

  it('reads 刚刚 under a minute and rounds minutes below an hour', () => {
    expect(formatWhen(now - 30_000, now)).toBe('刚刚')
    expect(formatWhen(at(2026, 11, 5, 11, 45), now)).toBe('15 分钟前')
  })

  it('keeps the clock time for earlier today, so bursts do not read alike', () => {
    expect(formatWhen(at(2026, 11, 5, 9, 0), now)).toBe('09:00')
    expect(formatWhen(at(2026, 11, 5, 10, 12), now)).toBe('10:12')
  })

  it('uses calendar days, not 24h spans', () => {
    // 13 hours back, but a different calendar day → 昨天, not "13 小时前".
    expect(formatWhen(at(2026, 11, 4, 23, 0), now)).toBe('昨天 23:00')
  })

  it('names the weekday within the past week', () => {
    // 2026-11-02 is a Monday.
    expect(formatWhen(at(2026, 11, 2, 8, 5), now)).toBe('周一 08:05')
  })

  it('falls back to a full date with the clock past a week', () => {
    expect(formatWhen(at(2026, 10, 29, 3, 45), now)).toBe('2026/10/29 03:45')
  })

  it('treats a future stamp as 刚刚', () => {
    expect(formatWhen(at(2026, 11, 5, 12, 5), now)).toBe('刚刚')
  })

  it('formats the tooltip with seconds', () => {
    const stamp = new Date(2026, 9, 29, 3, 45, 7).getTime()
    expect(formatExactWhen(stamp)).toBe('2026/10/29 03:45:07')
  })
})
