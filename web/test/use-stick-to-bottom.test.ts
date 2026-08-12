import { describe, expect, it } from 'vitest'
import { isNearBottom } from '../src/lib/use-stick-to-bottom'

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
