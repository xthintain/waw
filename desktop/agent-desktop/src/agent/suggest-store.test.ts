/**
 * The end-of-turn options slot.
 *
 * Three behaviours matter: a conversation keeps its own slot, a cleared frame
 * really removes it (the user replied), and a late snapshot loses to a newer
 * live frame instead of replacing it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  applySuggestion,
  clearAllSuggestions,
  clearSuggestion,
  getSuggestionsVersion,
  parseSuggestion,
  resetSuggestions,
  suggestionFor,
} from './suggest-store'

function frame(updatedAt: number, first = '发布') {
  return {
    sessionId: 's1',
    prompt: '发布吗？',
    options: [
      { value: first, label: first },
      { value: '不发布', label: '不发布' },
    ],
    updatedAt,
  }
}

afterEach(() => {
  resetSuggestions()
})

describe('suggest store', () => {
  it('keeps one slot per conversation', () => {
    applySuggestion('s1', frame(1))
    applySuggestion('s2', { ...frame(1), options: ['继续', '停止'] })
    expect(suggestionFor('s1')?.options[0]?.value).toBe('发布')
    expect(suggestionFor('s2')?.options[0]?.value).toBe('继续')
    expect(suggestionFor('s3')).toBeNull()
  })

  it('clears the slot on a null frame and on a local click', () => {
    applySuggestion('s1', frame(1))
    applySuggestion('s1', null)
    expect(suggestionFor('s1')).toBeNull()

    applySuggestion('s1', frame(2))
    clearSuggestion('s1')
    expect(suggestionFor('s1')).toBeNull()
  })

  it('lets the newer timestamp win, whatever arrives last', () => {
    applySuggestion('s1', frame(10, '新'))
    applySuggestion('s1', frame(5, '旧'))
    expect(suggestionFor('s1')?.options[0]?.value).toBe('新')
    applySuggestion('s1', frame(20, '更新'))
    expect(suggestionFor('s1')?.options[0]?.value).toBe('更新')
  })

  it('drops a malformed frame rather than half-painting it', () => {
    expect(parseSuggestion({ options: ['only one'], updatedAt: 1 })).toBeNull()
    expect(parseSuggestion({ options: ['a', 'b'] })).toBeNull()
    expect(parseSuggestion(null)).toBeNull()
    applySuggestion('s1', { options: ['a'], updatedAt: 1 })
    expect(suggestionFor('s1')).toBeNull()
  })

  it('dedupes and caps options at four', () => {
    const parsed = parseSuggestion({
      options: ['a', 'a', 'b', 'c', 'd', 'e'],
      updatedAt: 1,
    })
    expect(parsed?.options.map((o) => o.value)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('drops every slot when the host restarts', () => {
    applySuggestion('s1', frame(1))
    applySuggestion('s2', frame(1))
    clearAllSuggestions()
    expect(suggestionFor('s1')).toBeNull()
    expect(suggestionFor('s2')).toBeNull()
  })

  it('bumps the version so subscribers redraw', () => {
    const before = getSuggestionsVersion()
    applySuggestion('s1', frame(1))
    expect(getSuggestionsVersion()).toBeGreaterThan(before)
  })
})
