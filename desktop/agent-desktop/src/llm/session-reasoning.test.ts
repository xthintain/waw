import { beforeEach, describe, expect, it } from 'vitest'
import {
  forgetSessionReasoning,
  getSessionReasoning,
  pruneSessionReasoning,
  rebaseSessionReasoning,
  resetSessionReasoningCache,
  setSessionReasoning,
} from './session-reasoning'

class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

describe('per-session reasoning bindings', () => {
  beforeEach(() => {
    const storage = new MemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    })
    resetSessionReasoningCache()
  })

  it('keeps one effort per conversation', () => {
    setSessionReasoning('a', 'max')
    setSessionReasoning('b', 'low')
    expect(getSessionReasoning('a')).toBe('max')
    expect(getSessionReasoning('b')).toBe('low')
    expect(getSessionReasoning('missing')).toBeNull()
  })

  it('clears an override so the conversation follows the app default again', () => {
    setSessionReasoning('a', 'high')
    setSessionReasoning('a', null)
    expect(getSessionReasoning('a')).toBeNull()
  })

  it('moves the binding when a fresh session is rebased onto the host id', () => {
    setSessionReasoning('local', 'xhigh')
    rebaseSessionReasoning('local', 'host-id')
    expect(getSessionReasoning('local')).toBeNull()
    expect(getSessionReasoning('host-id')).toBe('xhigh')
  })

  it('drops stale rows but keeps live conversations', () => {
    setSessionReasoning('a', 'medium')
    setSessionReasoning('b', 'max')
    pruneSessionReasoning(['a'])
    expect(getSessionReasoning('a')).toBe('medium')
    expect(getSessionReasoning('b')).toBeNull()
  })

  it('forgets a deleted conversation', () => {
    setSessionReasoning('a', 'low')
    forgetSessionReasoning('a')
    expect(getSessionReasoning('a')).toBeNull()
  })

  it('ignores an unknown effort so a hand-edited file cannot poison the host', () => {
    const storage = globalThis.localStorage as MemoryStorage
    storage.setItem('waw:desktop:session-reasoning', JSON.stringify({ a: 'turbo', b: 'MAX' }))
    resetSessionReasoningCache()
    expect(getSessionReasoning('a')).toBeNull()
    expect(getSessionReasoning('b')).toBe('max')
  })
})
