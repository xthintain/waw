import { describe, expect, it } from 'vitest'
import { formatRunDuration } from './run-clock-format'

describe('formatRunDuration', () => {
  it('under a minute: seconds with hundredths and a unit', () => {
    expect(formatRunDuration(0)).toBe('0.00 s')
    expect(formatRunDuration(120)).toBe('0.12 s')
    expect(formatRunDuration(1_000)).toBe('1.00 s')
    expect(formatRunDuration(59_999)).toBe('59.99 s')
  })

  it('under an hour: minutes and seconds, zero-padded seconds', () => {
    expect(formatRunDuration(60_000)).toBe('1:00')
    expect(formatRunDuration(92_000)).toBe('1:32')
    expect(formatRunDuration(3_599_999)).toBe('59:59')
  })

  it('an hour or more: hours and minutes', () => {
    expect(formatRunDuration(3_600_000)).toBe('1h0min')
    expect(formatRunDuration(3_900_000)).toBe('1h5min')
    expect(formatRunDuration(7_320_000)).toBe('2h2min')
  })

  it('clamps a negative span to zero', () => {
    expect(formatRunDuration(-500)).toBe('0.00 s')
  })
})
