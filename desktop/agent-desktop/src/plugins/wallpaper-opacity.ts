/**
 * Optical wallpaper visibility model & per-wallpaper opacity persistence.
 *
 * Every wallpaper theme composites two translucent washes (`w.frame` and
 * `w.chat`) over `--waw-wallpaper-image`, so the artwork's true default
 * visibility in the chat area is NEVER 100% (typically 8%–35%).
 *
 * This module computes each theme's real default visibility `d` from its
 * actual CSS wash alphas, then maps the user's desired visibility `v` (0..1)
 * onto two independent GPU-composited CSS custom properties:
 *   - `--waw-wp-img-opacity` (image layer opacity, 0..1)
 *   - `--waw-wp-wash-scale`  (wash layer multiplier, 0..1)
 *
 * Guarantees:
 *   - `v === d` → `{ imgOpacity: 1, washScale: 1 }` (pixel-exact theme default)
 *   - `v === 0` → `{ imgOpacity: 0, washScale: 1 }` (wallpaper hidden, clean tint)
 *   - `v === 1` → `{ imgOpacity: 1, washScale: 0 }` (100% vivid, unobstructed artwork)
 */
import type { WallpaperTheme } from './wallpaper-theme-shared'
import { defaultStorage, type KeyValueStore } from './wallpaper-store'

export const OPACITY_KEY = 'waw:plugin:wallpaper:opacity'
export const OPACITY_HINT_KEY = 'waw:plugin:wallpaper:opacity-hint-seen'

const RGBA_ALPHA_RE = /rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/gi

const CORE_SCRIM_ALPHA: Record<string, number> = {
  weak: 0.82,
  mid: 0.66,
  strong: 0.5,
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value))
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** Split a CSS value on top-level commas (ignoring commas inside `(...)`). */
function splitCssList(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      const part = value.slice(start, i).trim()
      if (part) out.push(part)
      start = i + 1
    }
  }
  const tail = value.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

export interface SplitFrameLayers {
  image: string
  imageBlend: string
  wash: string
}

/**
 * Split `theme.wallpaper.frame` + `blend` into:
 *   - `image` (+ `imageBlend`): `var(--waw-wallpaper-image, none)` plus any
 *     non-`normal` blend helper (e.g. NOIR's `saturation` desaturation pass),
 *     rendered on `.desk::before` with `opacity: var(--waw-wp-img-opacity, 1)`.
 *   - `wash`: all `normal`-blended translucent wash gradients, rendered on
 *     `.desk::after` with `opacity: var(--waw-wp-wash-scale, 1)`.
 */
export function extractFrameLayers(
  frameCss: string,
  blendCss: string = 'normal',
): SplitFrameLayers {
  const layers = splitCssList(frameCss)
  const blends = splitCssList(blendCss)
  const imageParts: string[] = []
  const imageBlends: string[] = []
  const washParts: string[] = []

  layers.forEach((layer, idx) => {
    const mode = (blends[idx] ?? blends[blends.length - 1] ?? 'normal').toLowerCase()
    const isImageVar = layer.includes('var(--waw-wallpaper-image')
    if (isImageVar || mode !== 'normal') {
      imageParts.push(layer)
      imageBlends.push(mode)
    } else {
      washParts.push(layer)
    }
  })

  return {
    image: imageParts.length > 0 ? imageParts.join(', ') : 'var(--waw-wallpaper-image, none)',
    imageBlend: imageBlends.length > 0 ? imageBlends.join(', ') : 'normal',
    wash: washParts.length > 0 ? washParts.join(', ') : 'none',
  }
}

/** Average alpha across all `rgba(..., a)` color stops in a CSS gradient string. */
export function extractWashAlpha(gradientCss: string): number {
  if (!gradientCss) return 0
  let sum = 0
  let count = 0
  for (const match of gradientCss.matchAll(RGBA_ALPHA_RE)) {
    const a = Number(match[1])
    if (Number.isFinite(a)) {
      sum += clamp(a, 0, 1)
      count += 1
    }
  }
  return count > 0 ? sum / count : 0
}

/** Convenience accessor returning only the `.desk::after` wash CSS string. */
export function extractFrameWash(frameCss: string, blendCss: string = 'normal'): string {
  return extractFrameLayers(frameCss, blendCss).wash
}

/**
 * Real default visibility (0..1) of the wallpaper image inside the chat area,
 * derived directly from the active theme's wash alphas or core scrim level.
 */
export function themeDefaultVisibility(
  theme: WallpaperTheme | null,
  scrim: string = 'mid',
): number {
  if (!theme) {
    const scrimAlpha = CORE_SCRIM_ALPHA[scrim] ?? CORE_SCRIM_ALPHA.mid!
    return Math.round(clamp(1 - scrimAlpha, 0.05, 0.95) * 100) / 100
  }
  const frameAlpha = extractWashAlpha(theme.wallpaper.frame)
  const chatAlpha = extractWashAlpha(theme.wallpaper.chat)
  // Two washes stack over the photo in `.chat-page`: effective transmission is
  // `(1 - frameAlpha) * (1 - chatAlpha)`. Floor at 0.06 so the slider always
  // has room to dim down to 0% as well as brighten up to 100%.
  const transmitted = (1 - frameAlpha) * (1 - chatAlpha)
  return Math.round(clamp(transmitted, 0.06, 0.85) * 100) / 100
}

export interface OpacityLayers {
  imgOpacity: number
  washScale: number
}

/** Map desired visibility `v` (0..1) relative to theme default `d` onto the two CSS layers. */
export function computeOpacityLayers(visibility: number, defaultVisibility: number): OpacityLayers {
  const v = clamp(visibility, 0, 1)
  const d = clamp(defaultVisibility, 0.05, 0.95)
  if (Math.abs(v - d) < 0.005) {
    return { imgOpacity: 1, washScale: 1 }
  }
  if (v < d) {
    return {
      imgOpacity: round3(v / d),
      washScale: 1,
    }
  }
  return {
    imgOpacity: 1,
    washScale: round3((1 - v) / (1 - d)),
  }
}

export function normalizeVisibility(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.round(clamp(value, 0, 1) * 100) / 100
}

export function readOpacityMap(
  storage: KeyValueStore | null = defaultStorage(),
): Record<string, number> {
  if (!storage) return {}
  try {
    const raw = storage.getItem(OPACITY_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, number> = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const norm = normalizeVisibility(val)
      if (key && norm !== null) out[key] = norm
    }
    return out
  } catch {
    return {}
  }
}

export function readWallpaperOpacity(
  imageId: string,
  storage: KeyValueStore | null = defaultStorage(),
): number | null {
  if (!imageId) return null
  const map = readOpacityMap(storage)
  return imageId in map ? map[imageId]! : null
}

export function writeWallpaperOpacity(
  imageId: string,
  visibility: number | null,
  storage: KeyValueStore | null = defaultStorage(),
): void {
  if (!storage || !imageId) return
  const map = readOpacityMap(storage)
  if (visibility === null) {
    delete map[imageId]
  } else {
    const norm = normalizeVisibility(visibility)
    if (norm === null) return
    map[imageId] = norm
  }
  try {
    if (Object.keys(map).length === 0) storage.removeItem(OPACITY_KEY)
    else storage.setItem(OPACITY_KEY, JSON.stringify(map))
  } catch {
    /* ignore storage quota failures */
  }
}

/** Direct `:root` CSS variable mutation — instant 60fps with zero React tree re-render. */
export function applyWallpaperOpacityVars(layers: OpacityLayers | null): void {
  if (typeof document === 'undefined') return
  const style = document.documentElement.style
  if (!layers) {
    style.removeProperty('--waw-wp-img-opacity')
    style.removeProperty('--waw-wp-wash-scale')
    return
  }
  style.setProperty('--waw-wp-img-opacity', String(layers.imgOpacity))
  style.setProperty('--waw-wp-wash-scale', String(layers.washScale))
}
