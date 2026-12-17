import { describe, expect, it } from 'vitest'
import {
  bindRunClock,
  elapsedMsFromStartedAt,
  formatRunDuration,
  mergeContextGetIntoStatus,
  resolveContextLimit,
} from '../src/lib/chat-run-clock'

describe('resolveContextLimit', () => {
  it('服务端窗口优先于本地 128k 占位', () => {
    expect(resolveContextLimit(1_000_000, 128000)).toBe(1_000_000)
    expect(resolveContextLimit(undefined, 128000)).toBe(128000)
    expect(resolveContextLimit(undefined, undefined)).toBe(128000)
  })
})

describe('formatRunDuration', () => {
  it('一分钟内用整数秒（不带小数）', () => {
    expect(formatRunDuration(0)).toBe('0s')
    expect(formatRunDuration(120)).toBe('0s')
    expect(formatRunDuration(1_000)).toBe('1s')
    expect(formatRunDuration(28_330)).toBe('28s')
    expect(formatRunDuration(59_999)).toBe('59s')
  })

  it('一小时内用分:秒，秒补零', () => {
    expect(formatRunDuration(60_000)).toBe('1:00')
    expect(formatRunDuration(92_000)).toBe('1:32')
    expect(formatRunDuration(3_599_999)).toBe('59:59')
  })

  it('超过一小时用小时+分钟', () => {
    expect(formatRunDuration(3_600_000)).toBe('1h0min')
    expect(formatRunDuration(3_900_000)).toBe('1h5min')
    expect(formatRunDuration(7_320_000)).toBe('2h2min')
  })

  it('负数按 0 处理，不出现负号', () => {
    expect(formatRunDuration(-500)).toBe('0s')
  })
})

describe('bindRunClock / elapsedMsFromStartedAt', () => {
  it('有 startedAt 时写入 ref 并算出已过时长', () => {
    const ref = { current: null as number | null }
    const startedAt = new Date(Date.now() - 12_000).toISOString()
    expect(bindRunClock(ref, startedAt)).toBe(Date.parse(startedAt))
    expect(elapsedMsFromStartedAt(startedAt)).toBeGreaterThanOrEqual(12_000)
  })

  it('无 startedAt 时清空 ref，避免接着上一会话的表', () => {
    const ref = { current: 123 as number | null }
    expect(bindRunClock(ref, undefined)).toBeNull()
    expect(ref.current).toBeNull()
    expect(elapsedMsFromStartedAt(undefined)).toBe(0)
  })
})

describe('mergeContextGetIntoStatus', () => {
  it('GET 带 running+startedAt 时续本轮计时，采用服务端窗口', () => {
    const ref = { current: null as number | null }
    const startedAt = new Date(Date.now() - 45_000).toISOString()
    const next = mergeContextGetIntoStatus(
      null,
      {
        usedTokens: 173000,
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
        compressed: false,
        running: true,
        startedAt,
      },
      ref,
    )
    expect(next.running).toBe(true)
    expect(next.limitTokens).toBe(1_000_000)
    expect(next.elapsedMs).toBeGreaterThanOrEqual(45_000)
    expect(ref.current).toBe(Date.parse(startedAt))
  })

  it('本地已在跑时 GET 只刷新 token，不把 elapsed 打回 0', () => {
    const started = Date.now() - 8000
    const ref = { current: started }
    const next = mergeContextGetIntoStatus(
      {
        usedTokens: 10,
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
        compressed: false,
        elapsedMs: 8000,
        running: true,
      },
      {
        usedTokens: 20,
        limitTokens: 1_000_000,
        thresholdTokens: 800000,
        compressed: false,
        running: false,
      },
      ref,
    )
    expect(next.running).toBe(true)
    expect(next.usedTokens).toBe(20)
    expect(next.elapsedMs).toBe(8000)
    expect(ref.current).toBe(started)
  })
})
