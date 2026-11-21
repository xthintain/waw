import { describe, expect, it } from 'vitest'
import { TIP_EDGE, TIP_GAP, tipAnchor, tipBox, type TipAnchor } from './tip-placement'

const rect = (left: number, top: number, width = 24, height = 24) => ({
  left,
  top,
  width,
  height,
  bottom: top + height,
})

describe('tip anchor', () => {
  it('sits above the control when there is room', () => {
    expect(tipAnchor(rect(100, 400))).toEqual({ x: 112, y: 400 - TIP_GAP, above: true })
  })

  it('flips under a control at the top of the window', () => {
    expect(tipAnchor(rect(100, 20))).toEqual({ x: 112, y: 20 + 24 + TIP_GAP, above: false })
  })

  it('ignores a control that has not laid out', () => {
    expect(tipAnchor(rect(0, 0, 0, 0))).toBeNull()
  })
})

describe('tip box', () => {
  const anchor: TipAnchor = { x: 400, y: 300, above: true }

  it('lands exactly on the anchor at 100% zoom', () => {
    expect(tipBox(anchor, 60, 1024, 1)).toEqual({ left: 400, top: 300 })
  })

  it('divides by the UI zoom so the rendered bubble stays on its control', () => {
    // Left/top are layout lengths and the root zoom scales them; the anchor is
    // already in screen pixels. Without the division the bubble renders at
    // anchor * zoom — 60px above and left at 90%.
    expect(tipBox(anchor, 60, 1024, 0.9)).toEqual({ left: 400 / 0.9, top: 300 / 0.9 })
    expect(tipBox(anchor, 60, 1024, 1.5)).toEqual({ left: 400 / 1.5, top: 300 / 1.5 })
  })

  it('keeps the bubble inside the left edge, in screen pixels', () => {
    const box = tipBox({ x: 10, y: 300, above: true }, 60, 1024, 0.9)
    // Real centre = left * zoom, and the real half-width is 60 * 0.9 / 2.
    expect(box.left * 0.9).toBeCloseTo(TIP_EDGE + (60 * 0.9) / 2, 5)
  })

  it('keeps the bubble inside the right edge, in screen pixels', () => {
    const box = tipBox({ x: 1020, y: 300, above: true }, 60, 1024, 1.5)
    expect(box.left * 1.5).toBeCloseTo(1024 - TIP_EDGE - (60 * 1.5) / 2, 5)
  })

  it('treats a nonsense zoom as none', () => {
    expect(tipBox(anchor, 60, 1024, Number.NaN)).toEqual({ left: 400, top: 300 })
    expect(tipBox(anchor, 60, 1024, 0)).toEqual({ left: 400, top: 300 })
  })
})
