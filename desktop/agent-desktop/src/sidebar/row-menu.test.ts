import { describe, expect, it } from 'vitest'
import { placeMenu, ROW_MENU_EDGE } from './row-menu'

const viewport = { width: 1024, height: 768 }
const size = { width: 168, height: 220 }

describe('placeMenu', () => {
  it('opens down-right of the pointer when there is room', () => {
    expect(placeMenu({ x: 100, y: 200 }, size, viewport, 1)).toEqual({ left: 100, top: 200 })
  })

  it('flips to the left of the pointer near the right edge', () => {
    const { left } = placeMenu({ x: 1000, y: 200 }, size, viewport, 1)
    expect(left).toBe(1000 - size.width)
  })

  it('flips above the pointer near the bottom edge', () => {
    const { top } = placeMenu({ x: 100, y: 760 }, size, viewport, 1)
    expect(top).toBe(760 - size.height)
  })

  it('keeps the menu inside the window at any pointer position', () => {
    for (const pointer of [
      { x: 0, y: 0 },
      { x: 1024, y: 768 },
      { x: -20, y: -20 },
      { x: 512, y: 384 },
    ]) {
      const { left, top } = placeMenu(pointer, size, viewport, 1)
      expect(left).toBeGreaterThanOrEqual(ROW_MENU_EDGE)
      expect(left + size.width).toBeLessThanOrEqual(viewport.width - ROW_MENU_EDGE)
      expect(top).toBeGreaterThanOrEqual(ROW_MENU_EDGE)
      expect(top).toBeLessThanOrEqual(viewport.height - ROW_MENU_EDGE)
    }
  })

  it('divides the result by the UI zoom so fixed positioning lands under the pointer', () => {
    const placed = placeMenu({ x: 300, y: 300 }, size, { width: 1536, height: 1152 }, 1.5)
    expect(placed).toEqual({ left: 200, top: 200 })
  })
})
