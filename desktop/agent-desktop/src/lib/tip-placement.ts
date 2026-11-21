/**
 * Where a `Tip` bubble goes, as pure geometry.
 *
 * Two coordinate spaces meet here. `getBoundingClientRect()` reports screen
 * pixels — already through the UI zoom that the appearance settings put on
 * `documentElement` — while the bubble is a child of that element, so its
 * `left`/`top` are layout lengths that the zoom multiplies again. Feeding rect
 * values straight into `left`/`top` is what makes a label drift up and left of
 * its control at 90% zoom; everything below therefore takes the zoom factor and
 * converts at the last step.
 */

export type TipAnchor = { x: number; y: number; above: boolean }
export type TipBox = { left: number; top: number }
/** The part of a `DOMRect` the placement needs. */
export type TipRect = { left: number; top: number; width: number; height: number }

/** Space between the bubble and the control it names, in screen pixels. */
export const TIP_GAP = 7
/** Smallest distance the bubble keeps from the window's left/right edge. */
export const TIP_EDGE = 8
/** Below this the bubble would leave the window; it goes under the control. */
export const TIP_MIN_ROOM_ABOVE = 46

export function tipAnchor(rect: TipRect): TipAnchor | null {
  if (rect.width === 0 && rect.height === 0) return null
  const above = rect.top > TIP_MIN_ROOM_ABOVE
  return {
    x: rect.left + rect.width / 2,
    y: above ? rect.top - TIP_GAP : rect.top + rect.height + TIP_GAP,
    above,
  }
}

/**
 * Centre the bubble on the anchor, clamped into the window.
 *
 * @param bubbleWidth the bubble's `offsetWidth` (layout pixels, before zoom)
 * @param viewportWidth `window.innerWidth` (screen pixels)
 * @param zoom the root element's CSS zoom; 1 when unzoomed
 */
export function tipBox(
  anchor: TipAnchor,
  bubbleWidth: number,
  viewportWidth: number,
  zoom: number,
): TipBox {
  const factor = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const width = Math.max(0, bubbleWidth) * factor
  const min = TIP_EDGE + width / 2
  const max = viewportWidth - TIP_EDGE - width / 2
  const centre = Math.min(Math.max(anchor.x, min), Math.max(min, max))
  return { left: centre / factor, top: anchor.y / factor }
}
