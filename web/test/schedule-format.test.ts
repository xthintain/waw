import { describe, expect, it } from 'vitest'
import {
  describeRunAt,
  formatAbsolute,
  formatInterval,
  formatRelative,
} from '../src/lib/schedule-format'

// 固定「现在」：本地时间 2026-11-10 10:00，测试不依赖系统时钟。
const NOW = new Date('2026-11-10T10:00:00').getTime()

describe('describeRunAt', () => {
  it('几分钟后：相对时间 + 今天绝对时间', () => {
    const timing = describeRunAt(new Date(NOW + 3 * 60_000).toISOString(), NOW)
    expect(timing.relative).toBe('3 分钟后')
    expect(timing.absolute).toBe('今天 10:03')
    expect(timing.overdue).toBe(false)
  })

  it('跨天显示明天', () => {
    const timing = describeRunAt(new Date(NOW + 20 * 3_600_000).toISOString(), NOW)
    expect(timing.absolute).toBe('明天 06:00')
  })

  it('更远的日期带年月日', () => {
    expect(formatAbsolute(new Date('2026-11-14T08:05:00').getTime(), NOW)).toBe('2026-11-14 08:05')
  })

  it('已过点标记 overdue', () => {
    const timing = describeRunAt(new Date(NOW - 2 * 60_000).toISOString(), NOW)
    expect(timing.overdue).toBe(true)
    expect(timing.relative).toBe('2 分钟前')
  })

  it('非法时间不抛错', () => {
    const timing = describeRunAt('not-a-date', NOW)
    expect(timing.relative).toBe('时间未知')
    expect(timing.absolute).toBe('not-a-date')
    expect(timing.overdue).toBe(false)
  })
})

describe('formatRelative', () => {
  it('5 秒内视为即将触发', () => {
    expect(formatRelative(4_000)).toBe('即将触发')
    expect(formatRelative(-4_000)).toBe('即将触发')
  })

  it('秒 / 分钟 / 小时+分钟 / 天', () => {
    expect(formatRelative(30_000)).toBe('30 秒后')
    expect(formatRelative(45 * 60_000)).toBe('45 分钟后')
    expect(formatRelative(3 * 3_600_000 + 30 * 60_000)).toBe('3 小时 30 分钟后')
    expect(formatRelative(-2 * 86_400_000)).toBe('2 天前')
  })

  it('分钟取整后进位，不出现「60 分钟」', () => {
    expect(formatRelative(2 * 3_600_000 - 1)).toBe('2 小时后')
    expect(formatRelative(3_599_000)).toBe('1 小时后')
    expect(formatRelative(61_000)).toBe('1 分钟后')
  })
})

describe('formatInterval', () => {
  it('一次性任务返回 null', () => {
    expect(formatInterval(undefined)).toBeNull()
    expect(formatInterval(0)).toBeNull()
  })

  it('按最大整除单位展示', () => {
    expect(formatInterval(30_000)).toBe('每 30 秒')
    expect(formatInterval(5 * 60_000)).toBe('每 5 分钟')
    expect(formatInterval(2 * 3_600_000)).toBe('每 2 小时')
    expect(formatInterval(86_400_000)).toBe('每 1 天')
  })
})
