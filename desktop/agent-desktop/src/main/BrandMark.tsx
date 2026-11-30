/**
 * The product mark in the chat header.
 *
 * The sidebar already carries the logo at the top of the navigation column, but
 * once the sidebar is collapsed (Ctrl+B) the shell has no identity left — the
 * chat card fills the window and the top-right corner holds only the context
 * meter. This puts the same image beside it, so the header reads as "this is
 * WAW's workspace" in either sidebar state.
 *
 * Served from `public/` rather than imported: the same URL works in the browser
 * dev shell and inside the Tauri bundle, and the asset stays cacheable instead
 * of being inlined into the JS chunk.
 *
 * Purely decorative here — the sidebar's copy already announces "WAW" to a
 * screen reader, so a second `alt` would read the product name twice. Hence
 * `aria-hidden` plus an empty alt.
 */
export function BrandMark() {
  return (
    <img className="thread-brand-mark" src="/waw-logo.webp" alt="" aria-hidden draggable={false} />
  )
}
