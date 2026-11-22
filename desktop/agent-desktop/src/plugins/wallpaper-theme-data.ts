/**
 * Theme catalogue for the wallpaper plugin.
 *
 * A theme is the whole visual bundle the user asked for: wallpaper treatment +
 * typography + UI surfaces. Themes are a closed set of data; only their ids
 * are persisted. `wallpaper-theme-css.ts` turns one theme into the four
 * stylesheets the plugin injects.
 *
 * The catalogue is assembled from data-only family files (warm light, cool
 * light, dark, plus one gallery family per imported photo) so no single file
 * grows past the repo's size limit.
 * Binding/resolution logic lives in `wallpaper-themes.ts`.
 */
import { GLASS, NOIR, TERMINAL } from './wallpaper-theme-dark'
import { GALLERY_THEMES } from './wallpaper-theme-gallery'
import { ROSE } from './wallpaper-theme-gothic'
import { DAYLIGHT, GRAPHITE, LAGOON, MEADOW, PORCELAIN } from './wallpaper-theme-light-cool'
import { APRICOT, BLOSSOM, PAPER } from './wallpaper-theme-light-warm'
import type { WallpaperTheme } from './wallpaper-theme-shared'

export * from './wallpaper-theme-shared'
export { GLASS, NOIR, TERMINAL } from './wallpaper-theme-dark'
export * from './wallpaper-theme-gallery'
export { ROSE } from './wallpaper-theme-gothic'
export { DAYLIGHT, GRAPHITE, LAGOON, MEADOW, PORCELAIN } from './wallpaper-theme-light-cool'
export { APRICOT, BLOSSOM, PAPER } from './wallpaper-theme-light-warm'

export const THEMES: WallpaperTheme[] = [
  PAPER,
  PORCELAIN,
  DAYLIGHT,
  BLOSSOM,
  MEADOW,
  LAGOON,
  APRICOT,
  ROSE,
  GRAPHITE,
  GLASS,
  TERMINAL,
  NOIR,
  ...GALLERY_THEMES,
]
export const THEME_IDS = THEMES.map((theme) => theme.id)
export const DEFAULT_THEME_ID = GLASS.id

export const THEME_OPTIONS = THEMES.map((theme) => ({ value: theme.id, label: theme.label }))

export function themeById(id: unknown): WallpaperTheme | null {
  return typeof id === 'string' ? (THEMES.find((theme) => theme.id === id) ?? null) : null
}

export function isThemeId(id: unknown): id is string {
  return typeof id === 'string' && THEME_IDS.includes(id)
}
