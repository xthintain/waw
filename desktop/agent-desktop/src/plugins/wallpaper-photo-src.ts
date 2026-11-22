/**
 * Where a photo wallpaper's bytes come from.
 *
 * The app build serves them from `public/wallpapers/`, which Tauri embeds into
 * the binary. The standalone drop-in build replaces THIS MODULE at bundle time
 * with one that returns inline data URLs (`waw-plugin-wallpaper/scripts/build-dropin.mjs`),
 * so the single-file plugin carries its own photos and adding one never needs a
 * Rust rebuild. Every other wallpaper module is shared by both builds; this
 * function is the only seam.
 */
export interface PhotoSource {
  /** Full-size image URL used as the background. */
  url: string
  /** Small version for the gallery grid. */
  previewUrl: string
}

export function photoSource(id: string): PhotoSource {
  return { url: `/wallpapers/${id}.jpg`, previewUrl: `/wallpapers/${id}.thumb.jpg` }
}
