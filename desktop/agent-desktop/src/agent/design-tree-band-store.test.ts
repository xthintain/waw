import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  designTreeBandFocus,
  getDesignTreeBandVersion,
  isDesignBandCollapsed,
  requestDesignTreeFocus,
  resetDesignTreeBand,
  setDesignBandCollapsed,
} from './design-tree-band-store'

function installStorage(): Map<string, string> {
  const values = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  })
  return values
}

beforeEach(() => {
  resetDesignTreeBand()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetDesignTreeBand()
})

describe('design-tree band store', () => {
  it('starts expanded and remembers a collapse per conversation', () => {
    const values = installStorage()
    expect(isDesignBandCollapsed('s1')).toBe(false)

    setDesignBandCollapsed('s1', true)
    expect(isDesignBandCollapsed('s1')).toBe(true)
    expect(isDesignBandCollapsed('s2')).toBe(false)
    expect(values.get('waw.designTreeBand.s1')).toBe('0')

    // A fresh process reads the preference back from storage.
    resetDesignTreeBand()
    expect(isDesignBandCollapsed('s1')).toBe(true)
  })

  it('expands the band and bumps the request token when the dock asks', () => {
    installStorage()
    setDesignBandCollapsed('s1', true)
    const before = getDesignTreeBandVersion()

    requestDesignTreeFocus('s1')

    expect(isDesignBandCollapsed('s1')).toBe(false)
    expect(getDesignTreeBandVersion()).toBeGreaterThan(before)
    expect(designTreeBandFocus()).toEqual({ sessionId: 's1', token: 1 })

    requestDesignTreeFocus('s1')
    expect(designTreeBandFocus()?.token).toBe(2)
  })
})
