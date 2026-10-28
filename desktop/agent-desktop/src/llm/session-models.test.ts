import { beforeEach, describe, expect, it } from 'vitest'
import {
  forgetSessionModel,
  getSessionModel,
  pruneSessionModels,
  rebaseSessionModel,
  resetSessionModelCache,
  setSessionModel,
} from './session-models'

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

describe('per-session model bindings', () => {
  beforeEach(() => {
    const storage = new MemoryStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
    })
    resetSessionModelCache()
  })

  it('keeps one model per conversation', () => {
    setSessionModel('a', 'model-a')
    setSessionModel('b', 'model-b')
    expect(getSessionModel('a')).toBe('model-a')
    expect(getSessionModel('b')).toBe('model-b')
    expect(getSessionModel('missing')).toBeNull()
  })

  it('clears an override so the conversation follows the global pointer again', () => {
    setSessionModel('a', 'model-a')
    setSessionModel('a', null)
    expect(getSessionModel('a')).toBeNull()
  })

  it('moves the binding when a fresh session is rebased onto the host id', () => {
    setSessionModel('local', 'model-a')
    rebaseSessionModel('local', 'host-id')
    expect(getSessionModel('local')).toBeNull()
    expect(getSessionModel('host-id')).toBe('model-a')
  })

  it('drops stale rows but keeps live conversations', () => {
    setSessionModel('a', 'model-a')
    setSessionModel('b', 'model-b')
    pruneSessionModels(['a'])
    expect(getSessionModel('a')).toBe('model-a')
    expect(getSessionModel('b')).toBeNull()
  })

  it('forgets a deleted conversation', () => {
    setSessionModel('a', 'model-a')
    forgetSessionModel('a')
    expect(getSessionModel('a')).toBeNull()
  })
})
