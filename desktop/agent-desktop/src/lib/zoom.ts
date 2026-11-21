/**
 * The UI zoom applied to `document.documentElement` by the appearance settings.
 *
 * Pointer deltas arrive in screen-ish pixels while layout is in unzoomed CSS
 * pixels, so anything that follows the cursor (drag, resize) must divide by
 * this factor to stay under it at 75–150%.
 *
 * The appearance settings also write `--app-zoom` on the same element; that is
 * read first because some WebViews (WebKitGTK, which Tauri uses on Linux) do
 * not report `zoom` through `getComputedStyle` reliably.
 */
export function uiZoom(): number {
  if (typeof document === 'undefined') return 1
  const root = document.documentElement
  const declared = root.style.getPropertyValue('--app-zoom').trim()
  const value = Number.parseFloat(declared || getComputedStyle(root).zoom)
  return Number.isFinite(value) && value > 0 ? value : 1
}
