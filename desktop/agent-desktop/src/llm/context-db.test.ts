import { describe, expect, it } from 'vitest'
import { lookupContextTokens, parseModelContextTag, stripAliasPrefix } from './context-db'

describe('context-db (desktop local copy)', () => {
  it('matches by model name through proxy alias prefixes', () => {
    expect(lookupContextTokens('deepseek-v4.1-flash', 500_000)).toBe(128_000)
    expect(lookupContextTokens('ccs-claude-workbuddy--deepseek-v4.1-flash', 500_000)).toBe(128_000)
    expect(lookupContextTokens('workbuddy/glm-5.3-flash', 500_000)).toBe(200_000)
    expect(lookupContextTokens('ccs-claude-xai--grok-4.7', 500_000)).toBe(256_000)
    expect(lookupContextTokens('gemini-3-pro', 128_000)).toBe(2_000_000)
    expect(lookupContextTokens('gpt-5.2', 128_000)).toBe(200_000)
    expect(lookupContextTokens('claude-sonnet-5.5', 128_000)).toBe(200_000)
  })

  it('honors the [1M] suffix over the family default', () => {
    const { name, taggedTokens } = parseModelContextTag(
      'ccs-claude-magpie--workbuddy/deepseek-v4.1-flash[1M]',
    )
    expect(taggedTokens).toBe(1_000_000)
    expect(name).toBe('ccs-claude-magpie--workbuddy/deepseek-v4.1-flash')
    expect(
      lookupContextTokens('ccs-claude-magpie--workbuddy/deepseek-v4.1-flash[1M]', 500_000),
    ).toBe(1_000_000)
    expect(lookupContextTokens('glm-5.3-flash[1m]', 500_000)).toBe(1_000_000)
  })

  it('honors -1m tier markers and falls back for unknown names', () => {
    expect(lookupContextTokens('deepseek-v4.1-flash-1m', 500_000)).toBe(1_000_000)
    expect(lookupContextTokens('totally-unknown-model', 500_000)).toBe(500_000)
    expect(lookupContextTokens('totally-unknown-model', 128_000)).toBe(128_000)
  })

  it('strips alias prefixes in layers', () => {
    expect(stripAliasPrefix('ccs-claude-workbuddy--deepseek')).toBe('deepseek')
    expect(stripAliasPrefix('workbuddy/glm-5')).toBe('glm-5')
    expect(stripAliasPrefix('plain-model')).toBe('plain-model')
  })
})
