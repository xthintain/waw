import { describe, expect, it } from 'vitest'
import { averageTokPerSec, liveTokPerSec, noteOutput, resetRunUsage } from './usage'
import type { UsageMeter } from '../types'

const EMPTY: UsageMeter = {
  ctxUsed: 0,
  ctxCap: 0,
  outChars: 0,
  outTokens: 0,
  genActiveMs: 0,
  lastChunkAt: null,
}

describe('usage meter', () => {
  it('charges the burst time the stream buffer measured', () => {
    let usage = noteOutput(EMPTY, 40, 1_000, { tokens: 40, activeMs: 0 })
    usage = noteOutput(usage, 80, 9_000, { tokens: 80, activeMs: 800 })
    // 120 tokens over 0.8s.
    expect(usage.genActiveMs).toBe(800)
    expect(usage.outChars).toBe(120)
    expect(averageTokPerSec(usage)).toBeCloseTo(150, 5)
  })

  it('does not divide by four for CJK output (tokens arrive pre-measured)', () => {
    // 20 Chinese characters are ~20 tokens, not 5.
    const usage = noteOutput(EMPTY, 20, 1_000, { tokens: 20, activeMs: 0 })
    expect(usage.outTokens).toBe(20)
    expect(averageTokPerSec(noteOutput(usage, 20, 2_000, { tokens: 20, activeMs: 1_000 }))).toBe(
      Math.ceil(40 / 1),
    )
  })

  it('falls back to gap timing for direct (non-streamed) text actions', () => {
    let usage = noteOutput(EMPTY, 8, 1_000, { tokens: 2 })
    usage = noteOutput(usage, 8, 1_200, { tokens: 2 })
    // 200ms gap counted; a later gap over the burst limit is not.
    usage = noteOutput(usage, 8, 5_000, { tokens: 2 })
    expect(usage.genActiveMs).toBe(200)
    expect(usage.outTokens).toBe(6)
  })

  it('reports nothing before any output, and resets for a new run', () => {
    expect(averageTokPerSec(EMPTY)).toBeNull()
    const warm = noteOutput(EMPTY, 40, 1_000, { tokens: 40, activeMs: 600 })
    const reset = resetRunUsage(warm)
    expect(reset).toMatchObject({ outChars: 0, outTokens: 0, genActiveMs: 0, lastChunkAt: null })
    // The context reading survives a run boundary.
    expect(reset.ctxCap).toBe(warm.ctxCap)
  })

  it('still shows a rate when the whole reply arrived without streaming', () => {
    // One commit, no burst timing: the 400ms floor keeps it finite.
    const usage = noteOutput(EMPTY, 75, 1_000, { tokens: 75, activeMs: 0 })
    expect(averageTokPerSec(usage)).toBeCloseTo(187.5, 5)
  })

  it('adds the deltas still buffered to the live rate', () => {
    const committed = noteOutput(EMPTY, 40, 1_000, { tokens: 40, activeMs: 400 })
    // 100 more tokens arrived in the buffer over another 400ms.
    expect(liveTokPerSec(committed, 100, 400)).toBeCloseTo(175, 5)
    // Nothing generated yet → no rate, even with the floor available.
    expect(liveTokPerSec(EMPTY, 0, 900)).toBeNull()
  })
})
