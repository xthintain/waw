import { describe, expect, it } from 'vitest'
import {
  captureAnchorTopInView,
  scrollDeltaForGrowthAboveViewport,
  scrollDeltaToRestoreAnchor,
} from '../src/lib/scroll-anchor'

describe('scroll-anchor', () => {
  it('capture 相对视口顶距离', () => {
    expect(captureAnchorTopInView({ containerTop: 100, anchorTop: 140 })).toBe(40)
  })

  it('restore：锚点被下推后补偿 scrollTop', () => {
    // prepend 后锚点相对视口从 40 变成 840 → 需 +800 scrollTop
    expect(scrollDeltaToRestoreAnchor({ previousTopInView: 40, currentTopInView: 840 })).toBe(800)
  })

  it('视口上方增高才补偿 scrollTop', () => {
    expect(
      scrollDeltaForGrowthAboveViewport({ growth: 100, elementTopRelativeToViewport: -50 }),
    ).toBe(100)
    expect(
      scrollDeltaForGrowthAboveViewport({ growth: 100, elementTopRelativeToViewport: 0 }),
    ).toBe(100)
    expect(
      scrollDeltaForGrowthAboveViewport({ growth: 100, elementTopRelativeToViewport: 40 }),
    ).toBe(0)
    expect(
      scrollDeltaForGrowthAboveViewport({ growth: 0, elementTopRelativeToViewport: -10 }),
    ).toBe(0)
  })
})
