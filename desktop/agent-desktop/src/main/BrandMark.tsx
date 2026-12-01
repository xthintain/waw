/**
 * The product mark in the chat header.
 *
 * The sidebar already carries the logo at the top of the navigation column, but
 * once the sidebar is collapsed (Ctrl+B) the shell has no identity left — the
 * chat card fills the window and the top-right corner holds only the context
 * meter. This puts the same mark beside it, so the header reads as "this is
 * WAW's workspace" in either sidebar state.
 *
 * Same span + mask as the sidebar's `Mark`: the shape comes from
 * `public/waw-mark.png`, the colour from `var(--accent)`, so the header mark
 * follows the theme and the wallpaper without shipping a second asset.
 *
 * Purely decorative here — the sidebar's copy already announces "WAW" to a
 * screen reader, so a second label would read the product name twice. Hence
 * `aria-hidden`.
 */
export function BrandMark() {
  return <span className="thread-brand-mark" aria-hidden />
}
