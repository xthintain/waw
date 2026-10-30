/**
 * 设置浮层的几何：纯函数，不碰 DOM。
 *
 * 拖拽/缩放的每一步都从这里算，所以边界条件（视口过小、贴边、对边不动）在
 * 这里钉住，而不是靠手工拖一遍。
 */
import { describe, expect, it } from 'vitest'
import {
  PANEL_MARGIN,
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  clampPanelRect,
  defaultPanelRect,
  movePanelRect,
  resizePanelRect,
  type PanelRect,
} from './panel-geometry'

const VIEW = { width: 1440, height: 900 }

describe('defaultPanelRect', () => {
  it('centres the default size inside the viewport', () => {
    const rect = defaultPanelRect(VIEW)
    expect(rect.width).toBe(960)
    expect(rect.height).toBe(700)
    expect(rect.x).toBe((VIEW.width - 960) / 2)
    expect(rect.y).toBe((VIEW.height - 700) / 2)
  })

  it('degrades to the available track on a tiny viewport without going negative', () => {
    const rect = defaultPanelRect({ width: 300, height: 200 })
    expect(rect.width).toBe(300 - PANEL_MARGIN * 2)
    expect(rect.height).toBe(200 - PANEL_MARGIN * 2)
    expect(rect.x).toBeGreaterThanOrEqual(PANEL_MARGIN)
    expect(rect.y).toBeGreaterThanOrEqual(PANEL_MARGIN)
  })
})

describe('clampPanelRect', () => {
  it('pulls an oversized rect back into the viewport', () => {
    const rect = clampPanelRect({ x: -400, y: 5000, width: 5000, height: 4000 }, VIEW)
    expect(rect.width).toBe(VIEW.width - PANEL_MARGIN * 2)
    expect(rect.height).toBe(VIEW.height - PANEL_MARGIN * 2)
    expect(rect.x).toBe(PANEL_MARGIN)
    expect(rect.y).toBe(PANEL_MARGIN)
  })

  it('enforces the minimum size', () => {
    const rect = clampPanelRect({ x: 100, y: 100, width: 10, height: 10 }, VIEW)
    expect(rect.width).toBe(PANEL_MIN_WIDTH)
    expect(rect.height).toBe(PANEL_MIN_HEIGHT)
  })
})

describe('movePanelRect', () => {
  it('keeps the size and stops at the edges', () => {
    const start: PanelRect = { x: 200, y: 100, width: 800, height: 600 }
    const moved = movePanelRect(start, 10_000, -10_000, VIEW)
    expect(moved.width).toBe(start.width)
    expect(moved.height).toBe(start.height)
    expect(moved.x).toBe(VIEW.width - PANEL_MARGIN - start.width)
    expect(moved.y).toBe(PANEL_MARGIN)
  })

  it('moves freely when there is room', () => {
    const moved = movePanelRect({ x: 100, y: 100, width: 400, height: 400 }, 50, 25, VIEW)
    expect(moved).toMatchObject({ x: 150, y: 125 })
  })

  it('stops at the top-left margins too', () => {
    const moved = movePanelRect({ x: 100, y: 100, width: 400, height: 400 }, -10_000, -10_000, VIEW)
    expect(moved.x).toBe(PANEL_MARGIN)
    expect(moved.y).toBe(PANEL_MARGIN)
  })
})

describe('resizePanelRect', () => {
  it('holds the opposite edge while dragging east', () => {
    const start: PanelRect = { x: 200, y: 100, width: 600, height: 500 }
    const resized = resizePanelRect(start, 'e', 80, 0, VIEW)
    expect(resized.x).toBe(start.x)
    expect(resized.width).toBe(start.width + 80)
  })

  it('holds the opposite edge while dragging west', () => {
    const start: PanelRect = { x: 200, y: 100, width: 600, height: 500 }
    const resized = resizePanelRect(start, 'w', -80, 0, VIEW)
    expect(resized.x + resized.width).toBe(start.x + start.width)
    expect(resized.width).toBe(start.width + 80)
  })

  it('stops at the minimum instead of flipping the panel', () => {
    const start: PanelRect = { x: 200, y: 100, width: 600, height: 500 }
    const shrunk = resizePanelRect(start, 'e', -10_000, 0, VIEW)
    expect(shrunk.width).toBe(PANEL_MIN_WIDTH)
    expect(shrunk.x).toBe(start.x)
  })

  it('clamps growth at the viewport edge', () => {
    const start: PanelRect = { x: 200, y: 100, width: 600, height: 500 }
    const grown = resizePanelRect(start, 'e', 10_000, 0, VIEW)
    expect(grown.x + grown.width).toBe(VIEW.width - PANEL_MARGIN)
  })

  it('resizes both axes from a corner while the opposite corner stays put', () => {
    const start: PanelRect = { x: 200, y: 100, width: 600, height: 500 }
    const resized = resizePanelRect(start, 'se', 60, 40, VIEW)
    expect(resized).toMatchObject({ x: start.x, y: start.y, width: 660, height: 540 })
  })

  it('holds the north-west corner fixed origin when dragging the north edge', () => {
    const start: PanelRect = { x: 200, y: 200, width: 600, height: 500 }
    const resized = resizePanelRect(start, 'n', 0, -50, VIEW)
    expect(resized.y + resized.height).toBe(start.y + start.height)
    expect(resized.height).toBe(start.height + 50)
  })
})
