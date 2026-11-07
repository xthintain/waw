/**
 * The UI zoom applied to `document.documentElement` by the appearance settings.
 *
 * Pointer deltas arrive in screen-ish pixels while layout is in unzoomed CSS
 * pixels, so anything that follows the cursor (drag, resize) must divide by
 * this factor to stay under it at 75–150%.
 */
export function uiZoom(): number {
  if (typeof document === 'undefined') return 1
  const value = Number.parseFloat(getComputedStyle(document.documentElement).zoom)
  return Number.isFinite(value) && value > 0 ? value : 1
}
