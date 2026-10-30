import { clampPanelRect, defaultPanelRect, type PanelRect, type Viewport } from './panel-geometry'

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
export function loadPanelRect(viewport: Viewport = currentViewport()): PanelRect {
  try {
    const raw = localStorage.getItem(PANEL_RECT_STORAGE_KEY)
    if (!raw) return defaultPanelRect(viewport)
    const parsed = JSON.parse(raw) as Partial<PanelRect> | null
    if (!parsed || typeof parsed !== 'object') return defaultPanelRect(viewport)
    const fields = [parsed.x, parsed.y, parsed.width, parsed.height]
    if (fields.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
      return defaultPanelRect(viewport)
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

export function savePanelRect(rect: PanelRect): void {
  try {
    localStorage.setItem(PANEL_RECT_STORAGE_KEY, JSON.stringify(rect))
  } catch {
    // Storage disabled / quota: the panel still works for this session.
  }
}
