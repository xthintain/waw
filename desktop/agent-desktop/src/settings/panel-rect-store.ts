import {
  clampPanelRect,
  defaultPanelRect,
  type PanelRect,
  type PanelSize,
  type Viewport,
} from './panel-geometry'

export const PANEL_RECT_STORAGE_KEY = 'waw:desktop:settings-panel-rect'

function currentViewport(): Viewport {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  return { width: window.innerWidth, height: window.innerHeight }
}

/**
 * Read the last panel geometry. Anything malformed — bad JSON, missing or
 * non-numeric fields — falls back to the default rect instead of throwing on
 * boot, and a rect saved on a larger screen is clamped to the current one.
 */
export function loadPanelRect(
  viewport: Viewport = currentViewport(),
  storageKey: string = PANEL_RECT_STORAGE_KEY,
  preferred?: PanelSize,
): PanelRect {
  try {
    const raw = localStorage.getItem(storageKey)
    if (!raw) return defaultPanelRect(viewport, preferred)
    const parsed = JSON.parse(raw) as Partial<PanelRect> | null
    if (!parsed || typeof parsed !== 'object') return defaultPanelRect(viewport, preferred)
    const fields = [parsed.x, parsed.y, parsed.width, parsed.height]
    if (fields.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      return defaultPanelRect(viewport, preferred)
    }
    return clampPanelRect(
      {
        x: parsed.x as number,
        y: parsed.y as number,
        width: parsed.width as number,
        height: parsed.height as number,
      },
      viewport,
    )
  } catch {
    return defaultPanelRect(viewport)
  }
}

export function savePanelRect(rect: PanelRect, storageKey: string = PANEL_RECT_STORAGE_KEY): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(rect))
  } catch {
    // Storage disabled / quota: the panel still works for this session.
  }
}
