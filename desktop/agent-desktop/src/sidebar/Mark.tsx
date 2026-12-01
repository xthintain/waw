/**
 * The project mark.
 *
 * It is the WAW knot as an alpha mask (`public/waw-mark.png`) filled with
 * `var(--accent)`. The bitmap's own pixels never reach the screen: the mask
 * only supplies the shape, so the mark takes the light/dark token and, under a
 * wallpaper, that theme's accent — the wallpaper palette is declared on `.desk`
 * and does not follow `data-theme`.
 *
 * `alt` is the product name: the sidebar renders it once, at the top, and a
 * screen reader announcing "WAW" is the truthful reading of a logo. A masked
 * span has no `alt`, so `role="img"` + `aria-label` carry the same meaning.
 */
export function Mark() {
  return <span className="mark" role="img" aria-label="WAW" />
}
