import { describe, expect, it, vi } from 'vitest'
import { randomUUID } from '../src/shared/random-id'

describe('randomUUID', () => {
  it('无 crypto.randomUUID 时用 getRandomValues 生成 v4', () => {
    const orig = crypto.randomUUID
    // @ts-expect-error test shim
    crypto.randomUUID = undefined
    try {
      const id = randomUUID()
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    } finally {
      crypto.randomUUID = orig
    }
  })

  it('有 crypto.randomUUID 时优先使用', () => {
    const spy = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue('00000000-0000-4000-8000-000000000001')
    expect(randomUUID()).toBe('00000000-0000-4000-8000-000000000001')
    spy.mockRestore()
  })
})
