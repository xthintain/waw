import { describe, expect, it } from 'vitest'
import {
  bandConnector,
  bandStorageKey,
  readBandCollapsed,
  writeBandCollapsed,
} from './design-tree-band'

function fakeStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}

describe('design-tree band preferences', () => {
  it('keys the collapsed flag by conversation', () => {
    expect(bandStorageKey('s1')).toBe('waw.designTreeBand.s1')
  })

  it('reads as expanded unless the conversation was explicitly collapsed', () => {
    expect(readBandCollapsed(null, 's1')).toBe(false)
    const storage = fakeStorage({ 'waw.designTreeBand.s1': '0' })
    expect(readBandCollapsed(storage, 's1')).toBe(true)
    // Another conversation keeps its own answer.
    expect(readBandCollapsed(storage, 's2')).toBe(false)
  })

  it('writes a flag that reads back, and survives a throwing storage', () => {
    const storage = fakeStorage()
    writeBandCollapsed(storage, 's1', true)
    expect(storage.values.get('waw.designTreeBand.s1')).toBe('0')
    expect(readBandCollapsed(storage, 's1')).toBe(true)
    writeBandCollapsed(storage, 's1', false)
    expect(readBandCollapsed(storage, 's1')).toBe(false)

    const broken = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => writeBandCollapsed(broken, 's1', true)).not.toThrow()
    expect(readBandCollapsed(broken, 's1')).toBe(false)
  })
})

describe('design-tree band connectors', () => {
  it('marks child, sibling and step-back in a depth-first run', () => {
    expect(bandConnector(null, 0)).toBeNull()
    expect(bandConnector(0, 0)).toBe('→')
    expect(bandConnector(0, 1)).toBe('↳')
    expect(bandConnector(1, 1)).toBe('→')
    expect(bandConnector(1, 0)).toBe('↰')
    expect(bandConnector(2, 0)).toBe('↰')
  })
})
