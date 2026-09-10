import { describe, expect, it } from 'vitest'
import { fmtClock, fmtRuntime, pct, shortModel } from '../src/lib/format.js'

describe('format', () => {
  it('pct clamps used/cap to 0–100', () => {
    expect(pct(50, 128_000)).toBe(0)
    expect(pct(64_000, 128_000)).toBe(50)
    expect(pct(200_000, 128_000)).toBe(100)
    expect(pct(10, 0)).toBe(0)
  })

  it('fmtRuntime renders HH:MM:SS', () => {
    expect(fmtRuntime(0)).toBe('00:00:00')
    expect(fmtRuntime(23 * 60_000 + 15_000)).toBe('00:23:15')
    expect(fmtRuntime(3723_000)).toBe('01:02:03')
    expect(fmtRuntime(-5)).toBe('00:00:00')
  })

  it('fmtClock is HH:MM:SS', () => {
    expect(fmtClock(new Date('2026-09-10T15:42:07'))).toBe('15:42:07')
  })

  it('shortModel takes the last path segment', () => {
    expect(shortModel('deepseek-ai/DeepSeek-V4-Flash-0731')).toBe('DeepSeek-V4-Flash-0731')
    expect(shortModel('gpt-test')).toBe('gpt-test')
  })
})
