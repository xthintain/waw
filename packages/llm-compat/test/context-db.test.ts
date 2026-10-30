import { describe, expect, it } from 'vitest'
import { lookupContextTokens, parseModelContextTag, stripAliasPrefix } from '../src/context-db'
import { inferModelConfigDefaults } from '../src/model-defaults'

describe('context-db', () => {
  it('matches by model name through proxy alias prefixes', () => {
    expect(lookupContextTokens('deepseek-v4.1-flash', 500_000)).toBe(128_000)
    expect(lookupContextTokens('ccs-claude-workbuddy--deepseek-v4.1-flash', 500_000)).toBe(128_000)
    expect(lookupContextTokens('workbuddy/glm-5.3-flash', 500_000)).toBe(200_000)
    expect(lookupContextTokens('ccs-claude-xai--grok-4.7', 500_000)).toBe(256_000)
    expect(lookupContextTokens('gemini-3-pro', 128_000)).toBe(2_000_000)
    expect(lookupContextTokens('gpt-5.2', 128_000)).toBe(200_000)
    expect(lookupContextTokens('claude-sonnet-5.5', 128_000)).toBe(200_000)
    // 4.1 is its own window; the generic gpt-4 family pattern used to win first.
    expect(lookupContextTokens('gpt-4.1', 128_000)).toBe(1_047_576)
    expect(lookupContextTokens('gpt-4.1-mini', 128_000)).toBe(1_047_576)
    expect(lookupContextTokens('gpt-4o', 128_000)).toBe(128_000)
  })

  it('honors the [1M] suffix over the family default', () => {
    const tagged = 'ccs-claude-magpie--workbuddy/deepseek-v4.1-flash[1M]'
    expect(parseModelContextTag(tagged).taggedTokens).toBe(1_000_000)
    expect(lookupContextTokens(tagged, 500_000)).toBe(1_000_000)
    expect(lookupContextTokens('glm-5.3-flash[1m]', 500_000)).toBe(1_000_000)
  })

  it('honors -1m tier markers and falls back for unknown names', () => {
    expect(lookupContextTokens('deepseek-v4.1-flash-1m', 500_000)).toBe(1_000_000)
    expect(lookupContextTokens('totally-unknown-model', 500_000)).toBe(500_000)
  })

  it('strips alias prefixes in layers', () => {
    expect(stripAliasPrefix('ccs-claude-workbuddy--deepseek')).toBe('deepseek')
    expect(stripAliasPrefix('workbuddy/glm-5')).toBe('glm-5')
    expect(stripAliasPrefix('plain-model')).toBe('plain-model')
  })
})

describe('inferModelConfigDefaults uses the context db', () => {
  it('derives the window from the model name, not a family constant', () => {
    expect(inferModelConfigDefaults({ modelId: 'deepseek-v4.1-flash' }).contextTokens).toBe(128_000)
    expect(inferModelConfigDefaults({ modelId: 'gemini-3-pro' }).contextTokens).toBe(2_000_000)
    expect(inferModelConfigDefaults({ modelId: 'grok-4.7' }).contextTokens).toBe(256_000)
    expect(
      inferModelConfigDefaults({ modelId: 'ccs-claude-magpie--workbuddy/deepseek-v4.1-flash[1M]' })
        .contextTokens,
    ).toBe(1_000_000)
  })

  it('keeps reasoning ladders per family while the window comes from the name', () => {
    const d = inferModelConfigDefaults({ modelId: 'deepseek-v4.1-flash' })
    expect(d.supportedReasoningEfforts).toContain('max')
    expect(d.compressThresholdTokens).toBe(Math.floor(128_000 * 0.78))
    const unknown = inferModelConfigDefaults({ modelId: 'some-unknown-name' })
    expect(unknown.contextTokens).toBe(128_000)
  })
})
