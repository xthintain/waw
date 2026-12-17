import { describe, expect, it } from 'vitest'
import { formatIntegerSeconds, formatRunDuration } from './run-clock-format'

describe('formatRunDuration', () => {
  it('under a minute: integer seconds without decimals', () => {
    expect(formatRunDuration(0)).toBe('0s')
    expect(formatRunDuration(120)).toBe('0s')
    expect(formatRunDuration(1_000)).toBe('1s')
    expect(formatRunDuration(28_330)).toBe('28s')
    expect(formatRunDuration(59_999)).toBe('59s')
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
    expect(formatRunDuration(-500)).toBe('0s')
  })
})

describe('formatIntegerSeconds', () => {
  it('formats sub-minute durations as integer seconds', () => {
    expect(formatIntegerSeconds(0)).toBe('0s')
    expect(formatIntegerSeconds(450)).toBe('0s')
    expect(formatIntegerSeconds(1_950)).toBe('1s')
    expect(formatIntegerSeconds(59_999)).toBe('59s')
  })

  it('formats minute+ durations in colon or unit style without decimals', () => {
    expect(formatIntegerSeconds(65_400, 'colon')).toBe('1:05')
    expect(formatIntegerSeconds(65_400, 'unit')).toBe('1m05s')
    expect(formatIntegerSeconds(-10, 'colon')).toBe('0s')
    expect(formatIntegerSeconds(-10, 'unit')).toBe('')
  })
})
