/**
 * The project mark.
 *
 * It is the WAW knot as an alpha mask (`public/waw-mark.png`) filled with
 * `var(--accent)`. The bitmap's own pixels never reach the screen: the mask
 * only supplies the shape, so the mark takes the light/dark token and, under a
 * wallpaper, that theme's accent — the wallpaper palette is declared on `.desk`
 * and does not follow `data-theme`.
 *
 * `alt` is the product name: the titlebar renders it next to the "WAW" text and
 * the focus rail uses it as its header glyph — both are places where a screen
 * reader announcing "WAW" is the truthful reading of a logo. A masked span has
 * no `alt`, so `role="img"` + `aria-label` carry the same meaning (the titlebar
 * wraps it in `aria-hidden` because the text beside it already says the name).
 */
export function Mark() {
  return <span className="mark" role="img" aria-label="WAW" />
}
