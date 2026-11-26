/**
 * CSS generation for the wallpaper plugin.
 *
 * The structure is written once; a theme only supplies values. Four sheets are
 * produced because the plugin exposes four independent switches (chrome /
 * bubbles / font / settings), and each sheet must be self-sufficient when the
 * others are off.
 *
 * The image itself is never embedded here: `wallpaperVarCss` writes it once to
 * `--waw-wallpaper-image`, and every theme's `frame` references that variable.
 */
import type { WallpaperTheme } from './wallpaper-themes'
import { bubblesCss } from './wallpaper/bubbles'
import { chromeCss } from './wallpaper/chrome'
import { fontCss } from './wallpaper/font'
import { settingsCss } from './wallpaper/settings'
import type { ScrimLevel } from './wallpaper/tint'

export const THEME_VAR_KEY = 'wallpaper-theme-image'

/** One key per gated sheet, in injection order. */
export const THEME_KEYS = [
  'wallpaper-theme-chrome',
  'wallpaper-theme-bubbles',
  'wallpaper-theme-font',
  'wallpaper-theme-settings',
]

export interface ThemeSheets {
  chrome: string
  bubbles: string
  font: string
  settings: string
}

/** `url()` with a JSON-quoted string: safe for data:, https: and blob: URLs. */
export function wallpaperVarCss(url: string, fit = 'cover'): string {
  const size = fit === 'contain' ? 'contain' : fit === 'tile' ? '30vw auto' : 'cover'
  const repeat = fit === 'tile' ? 'repeat' : 'no-repeat'
  return `:root { --waw-wallpaper-image: url(${JSON.stringify(url)}); --waw-wallpaper-size: ${size}; --waw-wallpaper-repeat: ${repeat}; }`
}

export function themeCss(theme: WallpaperTheme, scrim: ScrimLevel = 'mid'): ThemeSheets {
  return {
    chrome: chromeCss(theme, scrim),
    bubbles: bubblesCss(theme),
    font: fontCss(theme),
    settings: settingsCss(theme),
  }
}
