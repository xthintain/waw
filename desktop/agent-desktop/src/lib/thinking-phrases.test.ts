import { describe, expect, it } from 'vitest'
import {
  THINKING_PHRASES,
  THINKING_PHRASE_ROTATE_MS,
  thinkingPhrase,
  thinkingPhraseSeed,
} from './thinking-phrases'

describe('thinking phrases', () => {
  it('offers a real rotation, each line short enough for the strip', () => {
    expect(THINKING_PHRASES.length).toBeGreaterThanOrEqual(12)
    expect(new Set(THINKING_PHRASES).size).toBe(THINKING_PHRASES.length)
    for (const phrase of THINKING_PHRASES) {
      expect(phrase).toBe(phrase.trim())
      // The strip shares its row with `N 步` and the run clock; a line that
      // wraps or truncates there is worse than the word it replaced.
      expect([...phrase].length).toBeLessThanOrEqual(8)
      expect(phrase).not.toMatch(/[A-Za-z]/)
    }
    expect(THINKING_PHRASE_ROTATE_MS).toBeGreaterThanOrEqual(3_000)
  })

  it('is stable for one seed and walks the whole list as the tick advances', () => {
    expect(thinkingPhrase(7)).toBe(thinkingPhrase(7))
    const seen = new Set<string>()
    for (let i = 0; i < THINKING_PHRASES.length; i += 1) seen.add(thinkingPhrase(i))
    expect(seen.size).toBe(THINKING_PHRASES.length)
  })

  it('keeps out-of-range seeds inside the list', () => {
    expect(THINKING_PHRASES).toContain(thinkingPhrase(-1))
    expect(THINKING_PHRASES).toContain(thinkingPhrase(Number.MAX_SAFE_INTEGER))
    expect(thinkingPhrase(-1)).toBe(THINKING_PHRASES[THINKING_PHRASES.length - 1])
  })

  it('spreads runs apart without depending on the clock', () => {
    expect(thinkingPhraseSeed('session-a:1')).toBe(thinkingPhraseSeed('session-a:1'))
    const seeds = new Set([1, 2, 3, 4, 5].map((n) => thinkingPhrase(thinkingPhraseSeed(`s${n}:9`))))
    expect(seeds.size).toBeGreaterThan(1)
  })
})
