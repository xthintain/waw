import { describe, expect, it } from 'vitest'
import { formatCountdown, formatScheduleAt, repeatLabel, toDateTimeLocal } from './schedule-format'

function at(year: number, month: number, day: number, hour: number, minute = 0): number {
  return new Date(year, month - 1, day, hour, minute).getTime()
}

describe('formatScheduleAt', () => {
  const now = at(2026, 11, 5, 12, 0)

  it('names today, tomorrow and yesterday with the clock', () => {
    expect(formatScheduleAt(at(2026, 11, 5, 18, 30), now)).toBe('今天 18:30')
    expect(formatScheduleAt(at(2026, 11, 6, 9, 5), now)).toBe('明天 09:05')
    expect(formatScheduleAt(at(2026, 11, 4, 23, 0), now)).toBe('昨天 23:00')
  })

  it('drops the year only within the current year', () => {
    expect(formatScheduleAt(at(2026, 12, 9, 9, 30), now)).toBe('12/09 09:30')
    expect(formatScheduleAt(at(2027, 1, 2, 9, 30), now)).toBe('2027/01/02 09:30')
  })
})

describe('formatCountdown', () => {
  const now = at(2026, 11, 5, 12, 0)

  it('counts minutes, hours and days', () => {
    expect(formatCountdown(now + 30_000, now)).toBe('即将触发')
    expect(formatCountdown(now + 5 * 60_000, now)).toBe('还有 5 分钟')
    expect(formatCountdown(now + (2 * 60 + 5) * 60_000, now)).toBe('还有 2 小时 5 分钟')
    expect(formatCountdown(now + (26 * 60 + 30) * 60_000, now)).toBe('还有 1 天 2 小时')
  })

  it('reports a due time instead of a negative countdown', () => {
    expect(formatCountdown(now - 1, now)).toBe('已到点')
  })
})

describe('repeatLabel / toDateTimeLocal', () => {
  it('labels the presets and arbitrary intervals', () => {
    expect(repeatLabel(undefined)).toBe('一次')
    expect(repeatLabel(86_400_000)).toBe('每天')
    expect(repeatLabel(7 * 86_400_000)).toBe('每周')
    expect(repeatLabel(2 * 3_600_000)).toBe('每 2 小时')
  })

  it('formats the input value from local parts, not UTC', () => {
    expect(toDateTimeLocal(at(2026, 11, 5, 18, 30))).toBe('2026-11-05T18:30')
  })
})
