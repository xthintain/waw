/**
 * Persistence for the wallpaper plugin.
 *
 * Two different kinds of state live here, and the split matters:
 *
 *   · settings  — written by the generic Settings page (declarative fields), so
 *                 the key/format is the shared `waw:plugin:settings:<id>` one;
 *   · local art — owned by this plugin. Data URLs are large, so the plugin
 *                 enforces its own caps and reports quota failures instead of
 *                 letting localStorage throw into a render.
 *
 * The storage is injectable (a Map-backed fake in tests, localStorage in the
 * browser) because the desktop test runner has no DOM.
 */
import type { BackgroundFit, BackgroundMotion } from '../plugin/types'
import {
  filterWallpapers,
  galleryImages,
  wallpaperUrl,
  type WallpaperImage,
  type WallpaperScope,
} from './wallpaper-catalog'
import { EMPTY_BINDINGS, normalizeBindings, type ThemeBindings } from './wallpaper-themes'

export interface KeyValueStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function defaultStorage(): KeyValueStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export const SETTINGS_ID = 'wallpaper'
export const LOCAL_KEY = 'waw:plugin:wallpaper:local'
export const ROTATION_KEY = 'waw:plugin:wallpaper:rotation'

/**
 * Storage budget, deliberately below the origin's total quota:
 * WebKitGTK (the Linux Tauri webview) gives roughly 5 MB per origin counted in
 * UTF-16 code units (~2.5 M chars), and the app stores other keys in the same
 * origin. 4 × 350 k + thumbnails stay under 1.4 M chars (~2.8 MB), leaving
 * headroom. Advertising more images than the budget can hold was the bug this
 * replaces.
 */
export const MAX_LOCAL_DATA_URL = 350_000
export const MAX_THUMB_DATA_URL = 80_000
export const MAX_LOCAL_IMAGES = 4
export const MAX_LOCAL_TOTAL_CHARS = 1_400_000

export type LocalWallpaper = {
  id: string
  label: string
  dataUrl: string
  /** Small 16:9 JPEG used by the gallery; absent on records from older builds. */
  thumbUrl?: string
  addedAt: number
}

export type RotationPreset = 'off' | '5m' | '15m' | '30m' | '1h' | '1d'
export type { WallpaperScope }

export interface WallpaperSettings {
  rotation: RotationPreset
  scope: WallpaperScope
  fit: BackgroundFit
  motion: BackgroundMotion
}

export const DEFAULT_SETTINGS: WallpaperSettings = {
  rotation: 'off',
  scope: 'all',
  fit: 'cover',
  motion: 'none',
}

export const ROTATION_OPTIONS: Array<{ value: RotationPreset; label: string }> = [
  { value: 'off', label: '关闭' },
  { value: '5m', label: '5 分钟' },
  { value: '15m', label: '15 分钟' },
  { value: '30m', label: '30 分钟' },
  { value: '1h', label: '1 小时' },
  { value: '1d', label: '每天' },
]

export const SCOPE_OPTIONS: Array<{ value: WallpaperScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'light', label: '浅色' },
  { value: 'deep', label: '深色' },
  { value: 'local', label: '我的图片' },
]

export const FIT_OPTIONS: Array<{ value: BackgroundFit; label: string }> = [
  { value: 'cover', label: '铺满' },
  { value: 'contain', label: '完整' },
  { value: 'tile', label: '平铺' },
]

export const MOTION_OPTIONS: Array<{ value: BackgroundMotion; label: string }> = [
  { value: 'none', label: '静止' },
  { value: 'drift', label: '漂移' },
  { value: 'zoom', label: '呼吸' },
]

const ROTATION_MS: Record<RotationPreset, number> = {
  off: 0,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '1d': 24 * 60 * 60_000,
}

export function rotationMs(preset: RotationPreset): number {
  return ROTATION_MS[preset] ?? 0
}

const ROTATION_VALUES = new Set<string>(ROTATION_OPTIONS.map((option) => option.value))
const SCOPE_VALUES = new Set<string>(SCOPE_OPTIONS.map((option) => option.value))
const FIT_VALUES = new Set<string>(FIT_OPTIONS.map((option) => option.value))
const MOTION_VALUES = new Set<string>(MOTION_OPTIONS.map((option) => option.value))

function pick<T extends string>(value: unknown, allowed: Set<string>, fallback: T): T {
  return typeof value === 'string' && allowed.has(value) ? (value as T) : fallback
}

function readJson(storage: KeyValueStore | null, key: string): unknown {
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    return raw ? (JSON.parse(raw) as unknown) : null
  } catch {
    return null
  }
}

export function readSettings(storage: KeyValueStore | null = defaultStorage()): WallpaperSettings {
  const raw = readJson(storage, `waw:plugin:settings:${SETTINGS_ID}`)
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    rotation: pick(record.rotation, ROTATION_VALUES, DEFAULT_SETTINGS.rotation),
    scope: pick(record.scope, SCOPE_VALUES, DEFAULT_SETTINGS.scope),
    fit: pick(record.fit, FIT_VALUES, DEFAULT_SETTINGS.fit),
    motion: pick(record.motion, MOTION_VALUES, DEFAULT_SETTINGS.motion),
  }
}

/**
 * Merge a patch over the stored settings (used by slash/commands).
 *
 * The raw record — not `readSettings()` — is the merge base: the Settings page
 * also stores fields this module does not type (the theme toggles), and a
 * rotation change must not wipe them.
 */
export function writeSettings(
  patch: Partial<WallpaperSettings>,
  storage: KeyValueStore | null = defaultStorage(),
): WallpaperSettings {
  const next = { ...readSettings(storage), ...patch }
  if (!storage) return next
  const raw = readJson(storage, `waw:plugin:settings:${SETTINGS_ID}`)
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  try {
    storage.setItem(`waw:plugin:settings:${SETTINGS_ID}`, JSON.stringify({ ...record, ...patch }))
  } catch {
    /* the in-memory value still applies for this call */
  }
  return next
}

function isLocalImage(value: unknown): value is LocalWallpaper {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (
    typeof row.id === 'string' &&
    row.id.length > 0 &&
    typeof row.label === 'string' &&
    typeof row.dataUrl === 'string' &&
    row.dataUrl.startsWith('data:image/') &&
    row.dataUrl.length <= MAX_LOCAL_DATA_URL &&
    typeof row.addedAt === 'number'
  )
}

/**
 * A thumbnail is an optimisation, not part of the record's identity. An
 * oversized/invalid thumb is dropped so the image still loads (the gallery
 * falls back to `dataUrl`), instead of the whole row disappearing on read.
 */
function normalizeThumb(row: LocalWallpaper): LocalWallpaper {
  const thumb = row.thumbUrl
  if (thumb === undefined) return row
  if (
    typeof thumb === 'string' &&
    thumb.startsWith('data:image/') &&
    thumb.length <= MAX_THUMB_DATA_URL
  ) {
    return row
  }
  const rest: LocalWallpaper = { ...row }
  delete rest.thumbUrl
  return rest
}

/**
 * When persistence itself is unavailable (privacy mode, a webview that throws
 * on setItem), the list still lives for this session. Keyed per storage object
 * so tests never see each other's fallback.
 */
const volatileByStore = new WeakMap<object, LocalWallpaper[]>()
let volatileNoStore: LocalWallpaper[] | null = null

function volatileFor(storage: KeyValueStore | null): LocalWallpaper[] | null {
  if (!storage) return volatileNoStore
  return volatileByStore.get(storage) ?? null
}

function rememberVolatile(storage: KeyValueStore | null, list: LocalWallpaper[]): void {
  if (!storage) volatileNoStore = list
  else volatileByStore.set(storage, list)
}

function forgetVolatile(storage: KeyValueStore | null): void {
  if (!storage) volatileNoStore = null
  else volatileByStore.delete(storage)
}

export function readLocal(storage: KeyValueStore | null = defaultStorage()): LocalWallpaper[] {
  const volatile = volatileFor(storage)
  if (volatile) return volatile.slice()
  const raw = readJson(storage, LOCAL_KEY)
  if (!Array.isArray(raw)) return []
  return raw.filter(isLocalImage).slice(0, MAX_LOCAL_IMAGES).map(normalizeThumb)
}

type WriteResult = { ok: true; volatile?: boolean } | { ok: false; reason: string }

function isQuotaError(err: unknown): boolean {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException) {
    return err.name === 'QuotaExceededError' || err.code === 22
  }
  return err instanceof Error && /quota|exceeded|storage.*full/i.test(err.message)
}

function writeLocal(
  list: LocalWallpaper[],
  storage: KeyValueStore | null = defaultStorage(),
): WriteResult {
  if (!storage) {
    rememberVolatile(null, list)
    return { ok: true, volatile: true }
  }
  try {
    storage.setItem(LOCAL_KEY, JSON.stringify(list))
    forgetVolatile(storage)
    return { ok: true }
  } catch (err) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        reason: '本地存储空间不足：请先删除一张，或换一张更小的图片',
      }
    }
    rememberVolatile(storage, list)
    return { ok: true, volatile: true }
  }
}

export type AddLocalResult =
  { ok: true; list: LocalWallpaper[]; volatile?: boolean } | { ok: false; reason: string }

export function addLocal(
  item: LocalWallpaper,
  storage: KeyValueStore | null = defaultStorage(),
): AddLocalResult {
  if (!item.dataUrl.startsWith('data:image/')) {
    return { ok: false, reason: '只接受图片文件' }
  }
  if (item.dataUrl.length > MAX_LOCAL_DATA_URL) {
    return { ok: false, reason: '图片压缩后仍然太大，请换一张更小的图片' }
  }
  const current = readLocal(storage)
  const clean = normalizeThumb(item)
  const list = [...current.filter((row) => row.id !== clean.id), clean]
  if (list.length > MAX_LOCAL_IMAGES) {
    return { ok: false, reason: `最多保留 ${MAX_LOCAL_IMAGES} 张本地壁纸，请先移除一张` }
  }
  const total = list.reduce((sum, row) => sum + row.dataUrl.length + (row.thumbUrl?.length ?? 0), 0)
  if (total > MAX_LOCAL_TOTAL_CHARS) {
    return {
      ok: false,
      reason: '本地存储空间不足：请先删除一张，或换一张更小的图片',
    }
  }
  const written = writeLocal(list, storage)
  return written.ok ? { ok: true, list, ...(written.volatile ? { volatile: true } : {}) } : written
}

export function removeLocal(
  id: string,
  storage: KeyValueStore | null = defaultStorage(),
): { ok: boolean; list: LocalWallpaper[]; reason?: string; volatile?: boolean } {
  const list = readLocal(storage).filter((row) => row.id !== id)
  const written = writeLocal(list, storage)
  return written.ok
    ? { ok: true, list, ...(written.volatile ? { volatile: true } : {}) }
    : { ok: false, list, reason: written.reason }
}

export function clearLocal(storage: KeyValueStore | null = defaultStorage()): {
  ok: boolean
  list: LocalWallpaper[]
  reason?: string
} {
  const written = writeLocal([], storage)
  return written.ok
    ? { ok: true, list: [] }
    : { ok: false, list: readLocal(storage), reason: written.reason }
}

export function makeLocalWallpaper(input: {
  dataUrl: string
  label: string
  thumbUrl?: string
  id?: string
  now?: number
}): LocalWallpaper {
  const now = input.now ?? Date.now()
  return {
    id: input.id ?? `local-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    label: input.label.trim() || '本地图片',
    dataUrl: input.dataUrl,
    ...(input.thumbUrl ? { thumbUrl: input.thumbUrl } : {}),
    addedAt: now,
  }
}

/** Local images as background contributions. */
export function localImages(local: LocalWallpaper[] = readLocal()): WallpaperImage[] {
  return local.map((row) => ({
    id: row.id,
    label: row.label,
    url: row.dataUrl,
    ...(row.thumbUrl ? { previewUrl: row.thumbUrl } : {}),
    fit: 'cover',
    motion: 'none',
  }))
}

/**
 * The images a rotation may pick from.
 *
 * `light` / `deep` name built-in tones; a local photo has no tone, so it only
 * joins the `all` and `local` pools. That is deliberate: guessing a photo's
 * brightness would be wrong half the time.
 */
export function poolImages(
  scope: WallpaperScope,
  local: LocalWallpaper[] = readLocal(),
): WallpaperImage[] {
  if (scope === 'local') return localImages(local)
  const builtin = filterWallpapers(scope).map((spec) => ({
    id: spec.id,
    label: spec.label,
    url: wallpaperUrl(spec),
    ...(spec.previewUrl ? { previewUrl: spec.previewUrl } : {}),
    fit: 'cover' as const,
    motion: 'none' as const,
    tone: spec.tone,
  }))
  return scope === 'all' ? [...builtin, ...localImages(local)] : builtin
}

/** The full gallery (built-ins first, then local art). */
export function allImages(local: LocalWallpaper[] = readLocal()): WallpaperImage[] {
  return [...galleryImages(), ...localImages(local)]
}

export interface RotationState {
  lastAppliedAt: number
  /** The interval the timestamp belongs to; a change restarts the countdown. */
  intervalMs: number
}

export function readRotationState(
  storage: KeyValueStore | null = defaultStorage(),
): RotationState | null {
  const raw = readJson(storage, ROTATION_KEY)
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  if (typeof row.lastAppliedAt !== 'number' || typeof row.intervalMs !== 'number') return null
  return { lastAppliedAt: row.lastAppliedAt, intervalMs: row.intervalMs }
}

export function writeRotationState(
  state: RotationState,
  storage: KeyValueStore | null = defaultStorage(),
): void {
  if (!storage) return
  try {
    storage.setItem(ROTATION_KEY, JSON.stringify(state))
  } catch {
    /* rotation is best-effort; never break a render for a timestamp */
  }
}

// ── Theme bindings ──────────────────────────────────────────────────────────
//
// Separate key, deliberately: the Settings page writes declared fields with a
// read-modify-write of the whole settings record, and a map living there would
// be vulnerable to stale React snapshots and the volatile-settings overlay.

export const THEME_BINDINGS_KEY = 'waw:plugin:wallpaper:theme-bindings'

const volatileBindingsByStore = new WeakMap<object, ThemeBindings>()
let volatileBindingsNoStore: ThemeBindings | null = null

function cloneBindings(bindings: ThemeBindings): ThemeBindings {
  return {
    version: 1,
    default: bindings.default,
    groups: { ...bindings.groups },
    images: { ...bindings.images },
  }
}

function bindingsVolatile(storage: KeyValueStore | null): ThemeBindings | null {
  if (!storage) return volatileBindingsNoStore
  return volatileBindingsByStore.get(storage) ?? null
}

export function readThemeBindings(storage: KeyValueStore | null = defaultStorage()): ThemeBindings {
  const volatile = bindingsVolatile(storage)
  if (volatile) return cloneBindings(volatile)
  return normalizeBindings(readJson(storage, THEME_BINDINGS_KEY))
}

/**
 * Theme bindings are tiny; a failed write degrades to session-only rather than
 * failing the interaction. Reads still agree with what the user just chose.
 */
export function writeThemeBindings(
  bindings: ThemeBindings,
  storage: KeyValueStore | null = defaultStorage(),
): WriteResult {
  const clean = normalizeBindings(bindings)
  if (!storage) {
    volatileBindingsNoStore = clean
    return { ok: true, volatile: true }
  }
  try {
    storage.setItem(THEME_BINDINGS_KEY, JSON.stringify(clean))
    volatileBindingsByStore.delete(storage)
    return { ok: true }
  } catch {
    volatileBindingsByStore.set(storage, clean)
    return { ok: true, volatile: true }
  }
}

export function clearThemeBindings(storage: KeyValueStore | null = defaultStorage()): WriteResult {
  return writeThemeBindings({ ...EMPTY_BINDINGS }, storage)
}
