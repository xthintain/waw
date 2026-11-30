/**
 * The project mark.
 *
 * It used to be a hand-drawn outline of the letters W-A-W in `currentColor`.
 * That glyph carried no identity beyond "three strokes", so the shell now ships
 * the real brand image (`waw-logo.webp`, copied from the repo root into
 * `public/`). Served from `public/` rather than imported, so the same URL works
 * in the browser dev shell and inside the Tauri bundle.
 *
 * `alt` is the product name: the sidebar renders it once, at the top, and a
 * screen reader announcing "WAW" is the truthful reading of a logo.
 */
export function Mark() {
  return <img className="mark" src="/waw-logo.webp" alt="WAW" draggable={false} />
}
