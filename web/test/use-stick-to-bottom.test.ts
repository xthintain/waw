import { describe, expect, it } from 'vitest'
import { isAtBottom, isNearBottom, isScrollUpward } from '../src/lib/use-stick-to-bottom'

function fakeEl(partial: {
  scrollHeight: number
  scrollTop: number
  clientHeight: number
}): HTMLElement {
  return partial as unknown as HTMLElement
}

describe('isNearBottom', () => {
  it('底部附近判定为 true', () => {
    expect(isNearBottom(fakeEl({ scrollHeight: 1000, scrollTop: 940, clientHeight: 50 }), 20)).toBe(
      true,
    )
  })

  it('远离底部判定为 false', () => {
    expect(isNearBottom(fakeEl({ scrollHeight: 1000, scrollTop: 100, clientHeight: 50 }), 72)).toBe(
      false,
    )
  })
})

describe('isAtBottom', () => {
  it('绝对底部判定为 true', () => {
    expect(isAtBottom(fakeEl({ scrollHeight: 1000, scrollTop: 950, clientHeight: 50 }))).toBe(true)
  })

  it('仅靠近但未到底部为 false', () => {
    expect(isAtBottom(fakeEl({ scrollHeight: 1000, scrollTop: 940, clientHeight: 50 }))).toBe(false)
  })
})

describe('isScrollUpward', () => {
  it('scrollTop 减小视为向上', () => {
    expect(isScrollUpward(200, 150)).toBe(true)
  })

  it('scrollTop 增大或不变不是向上', () => {
    expect(isScrollUpward(150, 200)).toBe(false)
    expect(isScrollUpward(150, 150)).toBe(false)
  })
})
