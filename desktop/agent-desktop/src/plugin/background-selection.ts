/**
 * Background selection: validation and effective-style resolution.
 *
 * The selection is a value from three directions — a plugin (`backgrounds.set`),
 * a reducer action, and localStorage on boot. All three go through
 * `normalizeBackground`, so a malformed value can never turn the white scrim
 * into a solid panel (an unknown `scrim` used to match no CSS rule and fall back
 * to opacity 1) or inject arbitrary CSS through `position`.
 */
import type {
  BackgroundFit,
  BackgroundMotion,
  BackgroundSelection,
  BackgroundImage,
  Scrim,
} from './types'

export const SCRIMS: readonly Scrim[] = ['weak', 'mid', 'strong']
const FITS: readonly BackgroundFit[] = ['cover', 'contain', 'tile']
const MOTIONS: readonly BackgroundMotion[] = ['none', 'drift', 'zoom']

export const WALLPAPER_OPACITY_MIN = 0.05
export const WALLPAPER_OPACITY_MAX = 1
export const DEFAULT_WALLPAPER_OPACITY = 1

export function normalizeWallpaperOpacity(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const clamped = Math.max(WALLPAPER_OPACITY_MIN, Math.min(WALLPAPER_OPACITY_MAX, value))
  return Math.round(clamped * 100) / 100
}

/** Conservative CSS background-position: keywords or percentages only. */
function normalizePosition(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > 40) return undefined
  if (/^[\d.]+%(\s+[\d.]+%)?$/.test(text)) return text
  if (/^(left|center|right)(\s+(top|center|bottom))?$/.test(text)) return text
  if (/^(top|bottom)(\s+(left|center|right))?$/.test(text)) return text
  return undefined
}

export function normalizeBackground(value: unknown): BackgroundSelection | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  if (
    typeof row.pluginId !== 'string' ||
    !row.pluginId ||
    typeof row.imageId !== 'string' ||
    !row.imageId ||
    typeof row.scrim !== 'string' ||
    !SCRIMS.includes(row.scrim as Scrim)
  ) {
    return null
  }
  const position = normalizePosition(row.position)
  const opacity = normalizeWallpaperOpacity(row.opacity)
  return {
    pluginId: row.pluginId,
    imageId: row.imageId,
    scrim: row.scrim as Scrim,
    ...(typeof row.fit === 'string' && FITS.includes(row.fit as BackgroundFit)
      ? { fit: row.fit as BackgroundFit }
      : {}),
    ...(typeof row.motion === 'string' && MOTIONS.includes(row.motion as BackgroundMotion)
      ? { motion: row.motion as BackgroundMotion }
      : {}),
    ...(position ? { position } : {}),
    ...(opacity !== undefined ? { opacity } : {}),
  }
}

export interface EffectiveBackground {
  fit: BackgroundFit
  motion: BackgroundMotion
  position: string
  /** Tile edge for `fit: 'tile'`; ignored otherwise. */
  tileSize: string
  /** Wallpaper image opacity in [0.05, 1]. */
  opacity: number
}

/** Selection overrides win over the image's own defaults. */
export function effectiveBackground(
  selection: BackgroundSelection | null,
  image: BackgroundImage,
): EffectiveBackground {
  const fit = selection?.fit ?? image.fit ?? 'cover'
  return {
    fit,
    motion: selection?.motion ?? image.motion ?? 'none',
    // A tiled image centered on a non-multiple offset crops the edge tile;
    // 0 0 starts the grid at the corner.
    position: selection?.position ?? image.position ?? (fit === 'tile' ? '0 0' : 'center'),
    // 640px keeps a detailed 1600×1000 scene legible while still repeating a
    // couple of times in a chat pane; 280px reduced strokes to sub-pixels.
    tileSize: image.tileSize ?? '640px',
    opacity: normalizeWallpaperOpacity(selection?.opacity) ?? DEFAULT_WALLPAPER_OPACITY,
  }
}
