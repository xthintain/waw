/**
 * The stream buffer is the reason the reducer stops churning per delta frame,
 * so its contract is worth pinning: coalesced notify, stable snapshot identity
 * while idle, part-merging for thinking, and take-clears-commit semantics.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  appendStreamText,
  appendStreamThinking,
  getStreamSnapshot,
  getStreamStats,
  resetStreamBuffers,
  STREAM_FLUSH_MS,
  subscribeStream,
  takeStream,
} from './stream-store'

beforeEach(() => {
  vi.useFakeTimers()
  resetStreamBuffers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('stream store', () => {
  it('coalesces rapid appends into one notify per flush window', () => {
    const seen: string[] = []
    subscribeStream('s1', () => seen.push(getStreamSnapshot('s1').text))
    appendStreamText('s1', 'a')
    appendStreamText('s1', 'b')
    appendStreamText('s1', 'c')
    expect(seen).toEqual([])
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    expect(seen).toEqual(['abc'])
  })

  it('counts slow deltas as generation time (not just fast bursts)', () => {
    // A slow model writes every 2s. The old 1.5s cutoff discarded those gaps,
    // so tok/s divided a few tokens by the 400ms floor and read absurdly high.
    appendStreamText('s1', 'a')
    vi.advanceTimersByTime(2_000)
    appendStreamText('s1', 'b')
    expect(getStreamStats('s1').activeMs).toBe(2_000)
  })

  it('treats a long stall as a new burst, not as generation', () => {
    appendStreamText('s1', 'a')
    vi.advanceTimersByTime(45_000)
    appendStreamText('s1', 'b')
    expect(getStreamStats('s1').activeMs).toBe(0)
  })

  it('keeps the snapshot identity while nothing is buffered', () => {
    const first = getStreamSnapshot('s1')
    appendStreamText('s1', 'hello')
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    const second = getStreamSnapshot('s1')
    expect(second.text).toBe('hello')
    expect(second).not.toBe(first)
    // Empty buffer → same object → subscribers skip the render.
    expect(getStreamSnapshot('s1')).toBe(second)
  })

  it('merges thinking deltas into the streaming part', () => {
    appendStreamThinking('s1', 'one ')
    appendStreamThinking('s1', 'two')
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    expect(getStreamSnapshot('s1').thinking).toHaveLength(1)
    expect(getStreamSnapshot('s1').thinking[0]?.text).toBe('one two')
    // Parts stay `streaming` in the buffer; flipping them to done is the
    // reducer's `thinking-finish` at commit time, not the buffer's business.
    appendStreamThinking('s1', 'next')
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    const parts = getStreamSnapshot('s1').thinking
    expect(parts).toHaveLength(1)
    expect(parts[0]?.text).toBe('one twonext')
  })

  it('take returns the buffer and clears it in the same step', () => {
    appendStreamText('s1', 'committed?')
    appendStreamThinking('s1', 'hmm')
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    const taken = takeStream('s1')
    expect(taken?.text).toBe('committed?')
    expect(taken?.thinking).toHaveLength(1)
    expect(getStreamSnapshot('s1').text).toBe('')
    expect(takeStream('s1')).toBeNull()
  })

  it('measures generation time between deltas, not between commits', () => {
    appendStreamText('s1', 'a')
    vi.advanceTimersByTime(100)
    appendStreamText('s1', 'b')
    vi.advanceTimersByTime(100)
    appendStreamThinking('s1', 'c')
    expect(takeStream('s1')?.activeMs).toBe(200)

    // A tool call happens: the wait before the next delta is not generation.
    vi.advanceTimersByTime(5000)
    appendStreamText('s1', 'd')
    vi.advanceTimersByTime(50)
    appendStreamText('s1', 'e')
    expect(takeStream('s1')?.activeMs).toBe(50)
  })

  it('reports buffered tokens and burst time for the live meter', () => {
    appendStreamText('s1', '你好世界')
    vi.advanceTimersByTime(120)
    appendStreamThinking('s1', 'hmm')
    vi.advanceTimersByTime(80)
    appendStreamText('s1', 'abcd')
    // 4 CJK chars ≈ 4 tokens, 4 ASCII ≈ 1 token, 3 ASCII thinking ≈ 1 token.
    const stats = getStreamStats('s1')
    expect(stats.tokens).toBe(6)
    expect(stats.activeMs).toBe(200)
    // Committing clears what the live meter was reading.
    takeStream('s1')
    expect(getStreamStats('s1')).toEqual({ tokens: 0, activeMs: 0 })
  })

  it('keeps conversations isolated', () => {
    appendStreamText('a', 'for a')
    appendStreamText('b', 'for b')
    vi.advanceTimersByTime(STREAM_FLUSH_MS)
    expect(getStreamSnapshot('a').text).toBe('for a')
    expect(getStreamSnapshot('b').text).toBe('for b')
    expect(takeStream('a')?.text).toBe('for a')
    expect(getStreamSnapshot('b').text).toBe('for b')
  })
})
