import { describe, expect, it } from 'vitest'
import { contextStatsAction } from './context-stats'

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
