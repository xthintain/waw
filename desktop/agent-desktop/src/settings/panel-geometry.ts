/**
 * Geometry for the floating Settings panel.
 *
 * Pure maths, no DOM: the panel rect is expressed in the coordinate space the
 * card actually lives in (root `zoom` already divided out by the caller), so
 * these functions can be tested in a node environment.
 */

export type Viewport = { width: number; height: number }

export type PanelRect = { x: number; y: number; width: number; height: number }

/** The size a panel opens at before the user drags it. */
export type PanelSize = { width: number; height: number }

export type PanelEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const PANEL_EDGES: PanelEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

export const PANEL_MIN_WIDTH = 420
export const PANEL_MIN_HEIGHT = 360
export const PANEL_MARGIN = 16
export const PANEL_DEFAULT_WIDTH = 960
export const PANEL_DEFAULT_HEIGHT = 700

/** Room the panel is allowed to use: the viewport minus one margin per side. */
function track(viewport: Viewport): { width: number; height: number } {
  return {
    width: Math.max(0, viewport.width - PANEL_MARGIN * 2),
    height: Math.max(0, viewport.height - PANEL_MARGIN * 2),
  }
}

/**
 * Clamp one axis length. When the viewport is smaller than the minimum the
 * length degrades to the available track instead of going negative.
 */
function clampSpan(value: number, limit: number, min: number): number {
  const upper = Math.max(0, limit)
  const lower = Math.min(min, upper)
  const next = Number.isFinite(value) ? value : upper
  return Math.min(Math.max(next, lower), upper)
}

/** Clamp an origin so the whole span stays between the margins. */
function clampPosition(value: number, size: number, extent: number): number {
  const upper = Math.max(PANEL_MARGIN, extent - PANEL_MARGIN - size)
  const next = Number.isFinite(value) ? value : PANEL_MARGIN
  return Math.min(Math.max(next, PANEL_MARGIN), upper)
}

export function defaultPanelRect(
  viewport: Viewport,
  preferred: PanelSize = { width: PANEL_DEFAULT_WIDTH, height: PANEL_DEFAULT_HEIGHT },
): PanelRect {
  const { width, height } = track(viewport)
  const size = {
    width: Math.min(preferred.width, width),
    height: Math.min(preferred.height, height),
  }
  return clampPanelRect(
    {
      x: (viewport.width - size.width) / 2,
      y: (viewport.height - size.height) / 2,
      ...size,
    },
    viewport,
  )
}

export function clampPanelRect(rect: PanelRect, viewport: Viewport): PanelRect {
  const { width: trackWidth, height: trackHeight } = track(viewport)
  const width = clampSpan(rect.width, trackWidth, PANEL_MIN_WIDTH)
  const height = clampSpan(rect.height, trackHeight, PANEL_MIN_HEIGHT)
  return {
    x: clampPosition(rect.x, width, viewport.width),
    y: clampPosition(rect.y, height, viewport.height),
    width,
    height,
  }
}

/** Translate without changing size; both axes stay inside the viewport. */
export function movePanelRect(
  rect: PanelRect,
  dx: number,
  dy: number,
  viewport: Viewport,
): PanelRect {
  return {
    ...rect,
    x: clampPosition(rect.x + dx, rect.width, viewport.width),
    y: clampPosition(rect.y + dy, rect.height, viewport.height),
  }
}

/**
 * Resize one axis while the opposite edge stays put.
 *
 * `fromStart` means the start edge is being dragged (west / north), so the end
 * edge is fixed and the origin moves. The size is clamped first; if the edge
 * hits a viewport boundary the panel stops growing rather than sliding.
 */
function resizeAxis(
  start: number,
  size: number,
  delta: number,
  fromStart: boolean,
  limit: number,
  min: number,
): { start: number; size: number } {
  const end = start + size
  if (fromStart) {
    const maxSize = Math.min(limit, end - PANEL_MARGIN)
    const nextSize = Math.min(Math.max(size - delta, Math.min(min, maxSize)), maxSize)
    return { start: end - nextSize, size: nextSize }
  }
  const maxSize = Math.min(limit, limit + PANEL_MARGIN - start)
  const nextSize = Math.min(Math.max(size + delta, Math.min(min, maxSize)), maxSize)
  return { start, size: nextSize }
}

export function resizePanelRect(
  rect: PanelRect,
  edge: PanelEdge,
  dx: number,
  dy: number,
  viewport: Viewport,
): PanelRect {
  // Start from a valid rect: an origin already outside the viewport would make
  // the "fixed opposite edge" maths push the panel further out.
  const base = clampPanelRect(rect, viewport)
  const { width: trackWidth, height: trackHeight } = track(viewport)
  let { x, width, y, height } = base

  if (edge.includes('e') || edge.includes('w')) {
    const axis = resizeAxis(base.x, base.width, dx, edge.includes('w'), trackWidth, PANEL_MIN_WIDTH)
    x = axis.start
    width = axis.size
  }
  if (edge.includes('n') || edge.includes('s')) {
    const axis = resizeAxis(
      base.y,
      base.height,
      dy,
      edge.includes('n'),
      trackHeight,
      PANEL_MIN_HEIGHT,
    )
    y = axis.start
    height = axis.size
  }

  return { x, y, width, height }
}
