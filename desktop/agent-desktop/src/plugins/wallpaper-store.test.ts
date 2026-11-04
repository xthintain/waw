import { describe, expect, it } from 'vitest'
import type { KeyValueStore } from './wallpaper-store'
import {
  DEFAULT_SETTINGS,
  LOCAL_KEY,
  MAX_LOCAL_DATA_URL,
  MAX_LOCAL_IMAGES,
  MAX_LOCAL_TOTAL_CHARS,
  ROTATION_KEY,
  SETTINGS_ID,
  THEME_BINDINGS_KEY,
  addLocal,
  allImages,
  clearThemeBindings,
  localImages,
  makeLocalWallpaper,
  poolImages,
  readLocal,
  readRotationState,
  readSettings,
  readThemeBindings,
  removeLocal,
  rotationMs,
  writeRotationState,
  writeSettings,
  writeThemeBindings,
} from './wallpaper-store'

function memoryStore(limit = Number.POSITIVE_INFINITY): KeyValueStore & {
  dump(): Record<string, string>
} {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      if (value.length > limit) throw new Error('quota')
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map),
  }
}

const IMAGE = 'data:image/jpeg;base64,AAAAAAAA'

describe('wallpaper settings', () => {
  it('falls back to defaults for missing, corrupt or unknown values', () => {
    expect(readSettings(null)).toEqual(DEFAULT_SETTINGS)
    const store = memoryStore()
    expect(readSettings(store)).toEqual(DEFAULT_SETTINGS)
    store.setItem(`waw:plugin:settings:${SETTINGS_ID}`, 'not json')
    expect(readSettings(store)).toEqual(DEFAULT_SETTINGS)
    store.setItem(
      `waw:plugin:settings:${SETTINGS_ID}`,
      JSON.stringify({ rotation: '2m', scope: 'nope', fit: 'stretch', motion: 'spin' }),
    )
    expect(readSettings(store)).toEqual(DEFAULT_SETTINGS)
  })

  it('reads valid values and merges patches', () => {
    const store = memoryStore()
    store.setItem(
      `waw:plugin:settings:${SETTINGS_ID}`,
      JSON.stringify({ rotation: '1h', scope: 'deep', fit: 'tile', motion: 'drift' }),
    )
    expect(readSettings(store)).toEqual({
      rotation: '1h',
      scope: 'deep',
      fit: 'tile',
      motion: 'drift',
    })
    expect(writeSettings({ rotation: 'off' }, store)).toEqual({
      rotation: 'off',
      scope: 'deep',
      fit: 'tile',
      motion: 'drift',
    })
    expect(readSettings(store).rotation).toBe('off')
  })

  it('keeps untyped fields (theme toggles) when the plugin patches a setting', () => {
    const store = memoryStore()
    store.setItem(
      `waw:plugin:settings:${SETTINGS_ID}`,
      JSON.stringify({ rotation: '1h', themeChrome: false, themeSettings: true }),
    )
    writeSettings({ rotation: 'off' }, store)
    const raw = JSON.parse(store.dump()[`waw:plugin:settings:${SETTINGS_ID}`] ?? '{}')
    expect(raw).toMatchObject({ rotation: 'off', themeChrome: false, themeSettings: true })
  })

  it('maps presets to milliseconds', () => {
    expect(rotationMs('off')).toBe(0)
    expect(rotationMs('5m')).toBe(5 * 60_000)
    expect(rotationMs('1d')).toBe(24 * 60 * 60_000)
  })
})

describe('local wallpapers', () => {
  it('accepts a valid image and rejects non-images / oversized payloads', () => {
    const store = memoryStore()
    const item = makeLocalWallpaper({ dataUrl: IMAGE, label: '山', id: 'local-1', now: 42 })
    expect(addLocal(item, store)).toEqual({ ok: true, list: [item] })
    expect(readLocal(store)).toEqual([item])

    expect(
      addLocal(makeLocalWallpaper({ dataUrl: 'data:text/plain,x', label: 'x' }), store),
    ).toEqual({ ok: false, reason: '只接受图片文件' })

    const huge = `data:image/jpeg;base64,${'A'.repeat(MAX_LOCAL_DATA_URL)}`
    const rejected = addLocal(makeLocalWallpaper({ dataUrl: huge, label: 'big' }), store)
    expect(rejected.ok).toBe(false)
  })

  it('keeps an image whose thumbnail is too large by dropping the thumb', () => {
    const store = memoryStore()
    const item = makeLocalWallpaper({
      dataUrl: IMAGE,
      label: 'noisy',
      id: 'local-thumb',
      now: 1,
      thumbUrl: `data:image/jpeg;base64,${'A'.repeat(90_000)}`,
    })
    expect(addLocal(item, store).ok).toBe(true)
    const [stored] = readLocal(store)
    expect(stored?.id).toBe('local-thumb')
    expect(stored?.thumbUrl).toBeUndefined()
  })

  it('caps the number of kept images', () => {
    const store = memoryStore()
    for (let i = 0; i < MAX_LOCAL_IMAGES; i++) {
      const result = addLocal(
        makeLocalWallpaper({ dataUrl: IMAGE, label: `图 ${i}`, id: `local-${i}` }),
        store,
      )
      expect(result.ok).toBe(true)
    }
    const overflow = addLocal(
      makeLocalWallpaper({ dataUrl: IMAGE, label: 'overflow', id: 'local-extra' }),
      store,
    )
    expect(overflow).toEqual({
      ok: false,
      reason: `最多保留 ${MAX_LOCAL_IMAGES} 张本地壁纸，请先移除一张`,
    })
    expect(readLocal(store)).toHaveLength(MAX_LOCAL_IMAGES)
  })

  it('keeps the gallery thumbnail alongside the full image', () => {
    const store = memoryStore()
    const thumb = 'data:image/jpeg;base64,BBBB'
    addLocal(
      makeLocalWallpaper({ dataUrl: IMAGE, thumbUrl: thumb, label: '带缩略图', id: 'thumb' }),
      store,
    )
    const [row] = readLocal(store)
    expect(row?.thumbUrl).toBe(thumb)
    expect(localImages(readLocal(store))[0]?.previewUrl).toBe(thumb)
  })

  it('enforces the aggregate budget, not just per-image caps', () => {
    const store = memoryStore()
    const big = `data:image/jpeg;base64,${'A'.repeat(MAX_LOCAL_DATA_URL - 30)}`
    const thumb = `data:image/jpeg;base64,${'B'.repeat(20_000)}`
    for (let i = 0; i < MAX_LOCAL_IMAGES; i++) {
      const result = addLocal(
        makeLocalWallpaper({ dataUrl: big, thumbUrl: thumb, label: `大图 ${i}`, id: `big-${i}` }),
        store,
      )
      if (i < MAX_LOCAL_IMAGES - 1) expect(result.ok).toBe(true)
      else {
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.reason).toContain('存储空间不足')
      }
    }
    const total = readLocal(store).reduce(
      (sum, row) => sum + row.dataUrl.length + (row.thumbUrl?.length ?? 0),
      0,
    )
    expect(total).toBeLessThanOrEqual(MAX_LOCAL_TOTAL_CHARS)
  })

  it('replaces an id instead of duplicating it', () => {
    const store = memoryStore()
    addLocal(makeLocalWallpaper({ dataUrl: IMAGE, label: '旧', id: 'local-1' }), store)
    const result = addLocal(
      makeLocalWallpaper({ dataUrl: `${IMAGE}B`, label: '新', id: 'local-1' }),
      store,
    )
    expect(result.ok).toBe(true)
    expect(readLocal(store)).toHaveLength(1)
    expect(readLocal(store)[0]?.label).toBe('新')
  })

  it('reports a quota failure instead of throwing', () => {
    const tight = memoryStore(IMAGE.length + 10)
    const result = addLocal(
      makeLocalWallpaper({ dataUrl: IMAGE, label: '放不下', id: 'local-1' }),
      tight,
    )
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('存储空间不足')
  })

  it('drops malformed persisted rows and clamps the list length', () => {
    const rows = [
      { id: 'ok', label: 'ok', dataUrl: IMAGE, addedAt: 1 },
      { id: '', label: 'bad', dataUrl: IMAGE, addedAt: 1 },
      { id: 'text', label: 'bad', dataUrl: 'data:text/html,x', addedAt: 1 },
      { id: 'no-time', label: 'bad', dataUrl: IMAGE },
    ]
    const store = memoryStore()
    store.setItem(LOCAL_KEY, JSON.stringify(rows))
    expect(readLocal(store).map((row) => row.id)).toEqual(['ok'])
  })

  it('removes one image and leaves the rest', () => {
    const store = memoryStore()
    addLocal(makeLocalWallpaper({ dataUrl: IMAGE, label: 'a', id: 'a' }), store)
    addLocal(makeLocalWallpaper({ dataUrl: IMAGE, label: 'b', id: 'b' }), store)
    const result = removeLocal('a', store)
    expect(result.ok).toBe(true)
    expect(result.list.map((row) => row.id)).toEqual(['b'])
  })
})

describe('pools', () => {
  const local = [makeLocalWallpaper({ dataUrl: IMAGE, label: '我的', id: 'local-1' })]

  it('keeps local images out of tone-scoped pools', () => {
    expect(poolImages('light', local).some((image) => image.id === 'local-1')).toBe(false)
    expect(poolImages('deep', local).some((image) => image.id === 'local-1')).toBe(false)
    expect(poolImages('all', local).some((image) => image.id === 'local-1')).toBe(true)
    expect(poolImages('local', local).map((image) => image.id)).toEqual(['local-1'])
  })

  it('combines built-ins and local art in the gallery', () => {
    const images = allImages(local)
    expect(images.some((image) => image.url.startsWith('data:image/svg+xml,'))).toBe(true)
    expect(images.find((image) => image.id === 'gothic-rose')?.previewUrl).toMatch(
      /^\/wallpapers\//,
    )
    expect(images.at(-1)?.id).toBe('local-1')
    expect(localImages(local)).toHaveLength(1)
  })
})

describe('rotation state', () => {
  it('round-trips and rejects malformed state', () => {
    const store = memoryStore()
    writeRotationState({ lastAppliedAt: 100, intervalMs: 300_000 }, store)
    expect(readRotationState(store)).toEqual({ lastAppliedAt: 100, intervalMs: 300_000 })
    store.setItem(ROTATION_KEY, JSON.stringify({ lastAppliedAt: 'soon' }))
    expect(readRotationState(store)).toBeNull()
    expect(readRotationState(null)).toBeNull()
  })
})

describe('theme bindings', () => {
  it('round-trips per-image and column bindings', () => {
    const store = memoryStore()
    expect(readThemeBindings(store)).toEqual({
      version: 1,
      default: null,
      groups: {},
      images: {},
    })
    writeThemeBindings(
      {
        version: 1,
        default: 'paper',
        groups: { light: 'glass', deep: 'none' },
        images: { aurora: 'porcelain' },
      },
      store,
    )
    expect(readThemeBindings(store)).toEqual({
      version: 1,
      default: 'paper',
      groups: { light: 'glass', deep: 'none' },
      images: { aurora: 'porcelain' },
    })
    expect(JSON.parse(store.dump()[THEME_BINDINGS_KEY])).toMatchObject({ default: 'paper' })
  })

  it('ignores corrupt data and unknown theme ids', () => {
    const store = memoryStore()
    store.setItem(THEME_BINDINGS_KEY, 'not json')
    expect(readThemeBindings(store).images).toEqual({})
    store.setItem(
      THEME_BINDINGS_KEY,
      JSON.stringify({ default: 'gone', groups: { light: 'gone' }, images: { a: 'gone' } }),
    )
    expect(readThemeBindings(store)).toEqual({
      version: 1,
      default: null,
      groups: {},
      images: {},
    })
  })

  it('keeps bindings in memory when persistence fails', () => {
    const store = memoryStore(0)
    const result = writeThemeBindings(
      { version: 1, default: 'noir', groups: {}, images: {} },
      store,
    )
    expect(result).toEqual({ ok: true, volatile: true })
    expect(readThemeBindings(store).default).toBe('noir')
  })

  it('clears every binding', () => {
    const store = memoryStore()
    writeThemeBindings(
      { version: 1, default: 'paper', groups: { light: 'glass' }, images: { a: 'noir' } },
      store,
    )
    clearThemeBindings(store)
    expect(readThemeBindings(store)).toEqual({
      version: 1,
      default: null,
      groups: {},
      images: {},
    })
  })
})
