import { describe, expect, it } from 'vitest'
import { getProviderIconUrl, hasProviderIcon } from '../src/lib/provider-icons'

describe('provider-icons', () => {
  it('maps known icon id to public url', () => {
    expect(getProviderIconUrl('deepseek')).toBe('/icons/providers/deepseek.svg')
    expect(hasProviderIcon('openai')).toBe(true)
  })

  it('returns undefined for unknown icon', () => {
    expect(getProviderIconUrl('unknown-vendor')).toBeUndefined()
    expect(hasProviderIcon('')).toBe(false)
  })
})
