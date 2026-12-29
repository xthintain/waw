import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatIntegerSeconds, formatRunDuration, formatTurnEndedAt } from './run-clock-format'
import {
  MAX_RUN_META_ENTRIES,
  RUN_META_KEY,
  pruneRunMetaMap,
  readRunMetaMap,
  writeRunMetaMap,
} from './run-meta-store'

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

describe('formatTurnEndedAt', () => {
  it('handles recent, over-two-days, future clock skew and invalid values', () => {
    const now = new Date(2026, 11, 29, 10, 30, 0).getTime()
    const recent = new Date(2026, 11, 28, 9, 5, 0).getTime()
    const overTwoDays = new Date(2026, 11, 25, 10, 0, 0).getTime()
    const futureSkew = new Date(2026, 11, 29, 12, 45, 0).getTime()

    expect(formatTurnEndedAt(recent, now)).toBe('12-28 09:05')
    expect(formatTurnEndedAt(overTwoDays, now)).toBe('2026-12-25')
    expect(formatTurnEndedAt(futureSkew, now)).toBe('12-29 12:45')
    expect(formatTurnEndedAt(0, now)).toBe('')
    expect(formatTurnEndedAt(Number.NaN, now)).toBe('')
    expect(formatTurnEndedAt(1e20, now)).toBe('')
  })
})

describe('run-meta-store', () => {
  const realStorage = globalThis.localStorage
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    ;(globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
      clear: () => {
        store.clear()
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size
      },
    }
  })

  afterEach(() => {
    ;(globalThis as { localStorage?: Storage }).localStorage = realStorage
  })

  it('filters invalid entries when reading', () => {
    store.set(
      RUN_META_KEY,
      JSON.stringify({
        ok: { elapsedMs: 1200, endedAt: 1000 },
        nullElapsed: { elapsedMs: null, endedAt: 2000 },
        badEnded: { elapsedMs: 100, endedAt: 0 },
        badElapsed: { elapsedMs: -1, endedAt: 2000 },
        wrongType: 'nope',
      }),
    )
    expect(readRunMetaMap()).toEqual({
      ok: { elapsedMs: 1200, endedAt: 1000 },
      nullElapsed: { elapsedMs: null, endedAt: 2000 },
    })
  })

  it('returns empty object on malformed JSON', () => {
    store.set(RUN_META_KEY, '{broken')
    expect(readRunMetaMap()).toEqual({})
  })

  it('truncates written entries to MAX_RUN_META_ENTRIES keeping newest endedAt', () => {
    const map: Record<string, { elapsedMs: number | null; endedAt: number }> = {}
    for (let i = 1; i <= MAX_RUN_META_ENTRIES + 25; i += 1) {
      map[`s-${i}`] = { elapsedMs: i * 10, endedAt: i * 1000 }
    }
    writeRunMetaMap(map)
    const persisted = readRunMetaMap()
    expect(Object.keys(persisted)).toHaveLength(MAX_RUN_META_ENTRIES)
    expect(persisted['s-1']).toBeUndefined()
    expect(persisted['s-25']).toBeUndefined()
    expect(persisted['s-26']).toEqual({ elapsedMs: 260, endedAt: 26_000 })
    expect(persisted[`s-${MAX_RUN_META_ENTRIES + 25}`]).toEqual({
      elapsedMs: (MAX_RUN_META_ENTRIES + 25) * 10,
      endedAt: (MAX_RUN_META_ENTRIES + 25) * 1000,
    })
  })

  it('prunes entries not present in validSessionIds without mutating input', () => {
    const input = {
      a: { elapsedMs: 100, endedAt: 1000 },
      b: { elapsedMs: null, endedAt: 2000 },
      c: { elapsedMs: 300, endedAt: 3000 },
    }
    const pruned = pruneRunMetaMap(input, ['a', 'c'])
    expect(pruned).toEqual({
      a: { elapsedMs: 100, endedAt: 1000 },
      c: { elapsedMs: 300, endedAt: 3000 },
    })
    expect(input.b).toEqual({ elapsedMs: null, endedAt: 2000 })
  })
})
