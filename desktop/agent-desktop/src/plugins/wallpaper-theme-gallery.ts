/**
 * Gallery themes: one theme per imported wallpaper (`~/Documents/*.jpg`).
 *
 * A theme is the whole visual bundle — wallpaper treatment, typography and UI
 * surfaces. Each one is tuned from its photo's own palette (median-cut quantise
 * + saturation scan), so applying a theme and its wallpaper together reads as
 * one piece instead of a generic skin over art.
 *
 * The data lives in two family files so neither grows past the repo's size
 * limit; this module only assembles them. Photo assets are bundled under
 * `public/wallpapers/` (see `wallpaper-catalog.ts`), so no theme carries a data
 * URL and none of them touch the storage budget.
 */
import {
  ALICE_WHITE,
  KIMONO_ROSE,
  RIBBON_PERIWINKLE,
  RIMURU_LILAC,
  SAKURA_CRIMSON,
  WINTER_WHITE,
} from './wallpaper-theme-gallery-light'
import { REZERO_BLUE, SNOW_DUSK, STARGAZER_NOIR } from './wallpaper-theme-gallery-dark'
import type { WallpaperTheme } from './wallpaper-theme-shared'

export {
  ALICE_WHITE,
  KIMONO_ROSE,
  RIBBON_PERIWINKLE,
  RIMURU_LILAC,
  SAKURA_CRIMSON,
  WINTER_WHITE,
} from './wallpaper-theme-gallery-light'
export { REZERO_BLUE, SNOW_DUSK, STARGAZER_NOIR } from './wallpaper-theme-gallery-dark'

/** One theme per imported wallpaper, in gallery order. */
export const GALLERY_THEMES: WallpaperTheme[] = [
  REZERO_BLUE,
  SAKURA_CRIMSON,
  RIBBON_PERIWINKLE,
  WINTER_WHITE,
  SNOW_DUSK,
  KIMONO_ROSE,
  ALICE_WHITE,
  RIMURU_LILAC,
  STARGAZER_NOIR,
]
