/**
 * Theme bindings for the wallpaper plugin.
 *
 * A binding says which theme applies to a wallpaper. Resolution order (first
 * value that is present wins; `'none'` is a real value that stops the chain):
 *
 *   1. a specific wallpaper  (images[imageId])
 *   2. its gallery column    (groups.light | groups.deep | groups.local)
 *   3. the default theme     (bindings.default)
 *   4. DEFAULT_THEME_ID      (defensive fallback)
 *
 * Bindings are stored separately from the plugin's declared settings so the
 * Settings page's read-modify-write of the settings record can never clobber a
 * map. Unknown theme ids are treated as absent rather than as "no theme":
 * removing a theme from the catalogue must not silently strip the whole skin.
 */
import { DEFAULT_THEME_ID, isThemeId, type WallpaperGroup } from './wallpaper-theme-data'

export * from './wallpaper-theme-data'

/** A first-class "no theme" value, distinct from "inherit". */
export const THEME_NONE = 'none'
export type ThemeBindingValue = string

export function isThemeBindingValue(value: unknown): value is ThemeBindingValue {
  return isThemeId(value) || value === THEME_NONE
}

export interface ThemeBindings {
  version: 1
  /** Missing/null = DEFAULT_THEME_ID; 'none' = no theme by default. */
  default: ThemeBindingValue | null
  groups: Partial<Record<WallpaperGroup, ThemeBindingValue>>
  images: Record<string, ThemeBindingValue>
}

export const EMPTY_BINDINGS: ThemeBindings = {
  version: 1,
  default: null,
  groups: {},
  images: {},
}

/** At most this many per-image bindings are persisted (the catalogue is far smaller). */
export const MAX_IMAGE_BINDINGS = 256

const GROUP_IDS: WallpaperGroup[] = ['light', 'deep', 'local']
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isImageKey(key: string): boolean {
  return key.length > 0 && key.length <= 128 && !FORBIDDEN_KEYS.has(key)
}

/**
 * Tolerant read: a corrupt/old/hand-edited record degrades to the empty set,
 * and unknown theme ids are dropped instead of becoming "no theme".
 */
export function normalizeBindings(raw: unknown): ThemeBindings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...EMPTY_BINDINGS }
  const row = raw as Record<string, unknown>
  const groups: Partial<Record<WallpaperGroup, ThemeBindingValue>> = {}
  if (row.groups && typeof row.groups === 'object' && !Array.isArray(row.groups)) {
    for (const group of GROUP_IDS) {
      const value = (row.groups as Record<string, unknown>)[group]
      if (isThemeBindingValue(value)) groups[group] = value
    }
  }
  const images: Record<string, ThemeBindingValue> = {}
  if (row.images && typeof row.images === 'object' && !Array.isArray(row.images)) {
    for (const [imageId, themeId] of Object.entries(row.images as Record<string, unknown>)) {
      if (!isImageKey(imageId) || !isThemeBindingValue(themeId)) continue
      if (Object.keys(images).length >= MAX_IMAGE_BINDINGS) break
      images[imageId] = themeId
    }
  }
  return {
    version: 1,
    default: isThemeBindingValue(row.default) ? row.default : null,
    groups,
    images,
  }
}

export type ThemeBindingTarget =
  | { kind: 'image'; imageId: string }
  | { kind: 'group'; group: WallpaperGroup }
  | { kind: 'default' }

/**
 * Return a new binding record with one target set (`themeId`), cleared
 * (`null`), or paused (`THEME_NONE`).
 */
export function bindTheme(
  bindings: ThemeBindings,
  target: ThemeBindingTarget,
  themeId: string | null,
): ThemeBindings {
  const next: ThemeBindings = {
    version: 1,
    default: bindings.default,
    groups: { ...bindings.groups },
    images: { ...bindings.images },
  }
  const valid = themeId === null ? null : isThemeBindingValue(themeId) ? themeId : null
  if (target.kind === 'default') {
    next.default = valid
  } else if (target.kind === 'group') {
    if (valid) next.groups[target.group] = valid
    else delete next.groups[target.group]
  } else if (valid) {
    // Re-inserting moves the key to the end; when over the cap, the oldest
    // insertion is the one dropped.
    delete next.images[target.imageId]
    next.images[target.imageId] = valid
    const keys = Object.keys(next.images)
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_IMAGE_BINDINGS))) {
      delete next.images[key]
    }
  } else {
    delete next.images[target.imageId]
  }
  return next
}

/** Drop bindings for images that no longer exist (e.g. after deleting local art). */
export function pruneImageBindings(
  bindings: ThemeBindings,
  validImageIds: Iterable<string>,
): ThemeBindings {
  const valid = new Set(validImageIds)
  const images: Record<string, ThemeBindingValue> = {}
  for (const [imageId, themeId] of Object.entries(bindings.images)) {
    if (valid.has(imageId)) images[imageId] = themeId
  }
  return { ...bindings, images }
}

export interface ResolvedTheme {
  /** null when the winning binding is THEME_NONE. */
  id: string | null
  source: 'image' | 'group' | 'default' | 'fallback'
}

function pick(value: string | undefined, source: ResolvedTheme['source']): ResolvedTheme | null {
  if (!isThemeBindingValue(value)) return null
  return { id: value === THEME_NONE ? null : value, source }
}

/**
 * Which theme applies to one wallpaper. Unknown ids fall through rather than
 * disabling the skin (see the module header).
 */
export function resolveTheme(
  bindings: ThemeBindings,
  imageId: string,
  group: WallpaperGroup | null,
): ResolvedTheme {
  const imageTheme = pick(bindings.images[imageId], 'image')
  if (imageTheme) return imageTheme
  const groupTheme = group ? pick(bindings.groups[group], 'group') : null
  if (groupTheme) return groupTheme
  const defaultTheme = pick(bindings.default ?? undefined, 'default')
  if (defaultTheme) return defaultTheme
  return { id: DEFAULT_THEME_ID, source: 'fallback' }
}

/** The gallery column a wallpaper belongs to. Local art always wins. */
export function groupForImage(image: { tone?: string }, isLocal: boolean): WallpaperGroup {
  if (isLocal) return 'local'
  return image.tone === 'deep' ? 'deep' : 'light'
}
