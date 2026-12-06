import { describe, expect, it } from 'vitest'
import { contextStatsAction } from './context-stats'
import { reducer } from './reducer'
import { initialState } from './state'

describe('contextStatsAction', () => {
  it('carries the whole snapshot, split included', () => {
    const action = contextStatsAction('s1', {
      usedTokens: 37_328,
      limitTokens: 60_000,
      thresholdTokens: 51_000,
      compressed: false,
      compressing: false,
      blocking: true,
      enabled: true,
      measured: true,
      promptTokens: 7480,
      toolTokens: 11_726,
      historyTokens: 18_122,
    })
    expect(action).toEqual({
      type: 'context-stats',
      sessionId: 's1',
      stats: {
        usedTokens: 37_328,
        limitTokens: 60_000,
        thresholdTokens: 51_000,
        compressed: false,
        compressing: false,
        blocking: true,
        enabled: true,
        measured: true,
        promptTokens: 7480,
        toolTokens: 11_726,
        historyTokens: 18_122,
      },
    })
  })

  it('leaves absent optional fields absent rather than undefined', () => {
    const action = contextStatsAction('s1', {
      usedTokens: 1,
      limitTokens: 60_000,
      thresholdTokens: 51_000,
      compressed: false,
    })
    expect(action && Object.keys(action.stats).sort()).toEqual(
      ['compressed', 'limitTokens', 'thresholdTokens', 'usedTokens'].sort(),
    )
  })

  it('makes no claim when the host returned no snapshot', () => {
    expect(contextStatsAction('s1', null)).toBeNull()
    expect(contextStatsAction('s1', undefined)).toBeNull()
  })
})

describe('context-stats unified timeline reducer', () => {
  it('ignores out-of-order stale seq frames and preserves completion receipt across run frames', () => {
    let state = initialState()
    const sid = state.activeSessionId

    state = reducer(state, {
      type: 'context-stats',
      sessionId: sid,
      stats: {
        seq: 2,
        usedTokens: 112_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: false,
        compressing: true,
        blocking: true,
        phase: 'compacting',
        beforeTokens: 112_000,
        reason: 'threshold',
      },
    })
    expect(state.contextBySession[sid]?.blocking).toBe(true)

    // Stale seq=1 must be ignored rather than unblocking or regressing tokens.
    state = reducer(state, {
      type: 'context-stats',
      sessionId: sid,
      stats: {
        seq: 1,
        usedTokens: 90_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: false,
        compressing: false,
        blocking: false,
      },
    })
    expect(state.contextBySession[sid]?.seq).toBe(2)
    expect(state.contextBySession[sid]?.blocking).toBe(true)

    // Completion frame seq=3 records receipt.
    state = reducer(state, {
      type: 'context-stats',
      sessionId: sid,
      stats: {
        seq: 3,
        usedTokens: 46_000,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: true,
        compressing: false,
        blocking: false,
        phase: 'done',
        beforeTokens: 112_000,
        savedTokens: 66_000,
        reason: 'summary-ready',
      },
    })
    expect(state.contextBySession[sid]?.blocking).toBe(false)
    expect(state.contextBySession[sid]?.lastCompact).toMatchObject({
      seq: 3,
      beforeTokens: 112_000,
      afterTokens: 46_000,
      savedTokens: 66_000,
    })

    // Subsequent run frame seq=4 keeps the recent receipt visible and blocks raw usage-metrics override.
    state = reducer(state, {
      type: 'context-stats',
      sessionId: sid,
      stats: {
        seq: 4,
        usedTokens: 47_500,
        limitTokens: 128_000,
        thresholdTokens: 108_800,
        compressed: true,
        compressing: false,
        blocking: false,
        phase: 'idle',
        reason: 'run',
      },
    })
    expect(state.contextBySession[sid]?.lastCompact?.savedTokens).toBe(66_000)

    state = reducer(state, {
      type: 'usage-metrics',
      sessionId: sid,
      ctxUsed: 99_999,
      ctxCap: 128_000,
    })
    expect(state.usageBySession[sid]?.ctxUsed).toBe(47_500)
  })
})
