import { describe, expect, it } from 'vitest'
import {
  WALLPAPERS,
  filterWallpapers,
  galleryImages,
  groupOf,
  nextInPool,
  randomFromPool,
  wallpaperPreview,
  wallpaperUrl,
} from './wallpaper-catalog'

describe('wallpaper catalogue', () => {
  it('has unique ids and labels', () => {
    const ids = WALLPAPERS.map((spec) => spec.id)
    const labels = WALLPAPERS.map((spec) => spec.label)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('serves every wallpaper as a self-contained URL the renderer can embed', () => {
    for (const spec of WALLPAPERS) {
      expect(spec.label.length).toBeGreaterThan(0)
      expect(spec.hint.length).toBeGreaterThan(0)
      const url = wallpaperUrl(spec)
      if (spec.url) {
        // An explicit override: the spec pins its own URL.
        expect(spec.svg).toBeUndefined()
        expect(url).toBe(spec.url)
        continue
      }
      if (!spec.svg) {
        // A photo built-in resolves its bytes through the photo source seam, so
        // the same catalogue serves the app build (site-relative asset) and the
        // standalone drop-in build (inline data URL).
        expect(url.length).toBeGreaterThan(0)
        expect(url.startsWith('/wallpapers/') || url.startsWith('data:image/')).toBe(true)
        expect(wallpaperPreview(spec).length).toBeGreaterThan(0)
        continue
      }
      expect(url.startsWith('data:image/svg+xml,')).toBe(true)
      const svg = decodeURIComponent(url.slice('data:image/svg+xml,'.length))
      expect(svg.startsWith('<svg')).toBe(true)
      expect(svg).toContain('viewBox="0 0 1600 1000"')
      // Offline by construction: no script and no remote reference.
      expect(svg).not.toContain('<script')
      expect(svg).not.toMatch(/href="https?:/)
      expect(svg).not.toMatch(/url\(https?:/)
      // Everything that would terminate a CSS url() or break a data URL is
      // percent-encoded, so the renderer can embed it as-is.
      expect(url).not.toContain('#')
      expect(url).not.toContain('"')
      expect(url).not.toContain('<')
    }
  })

  it('galleryImages mirrors the catalogue with defaults the renderer understands', () => {
    const images = galleryImages()
    expect(images).toHaveLength(WALLPAPERS.length)
    expect(images.map((image) => image.id)).toEqual(WALLPAPERS.map((spec) => spec.id))
    for (const image of images) {
      expect(image.fit).toBe('cover')
      expect(image.motion).toBe('none')
      expect(image.url.startsWith('data:image/svg+xml,') || image.url.startsWith('/')).toBe(true)
    }
  })

  it('splits light/deep scopes for rotation', () => {
    const light = filterWallpapers('light')
    const deep = filterWallpapers('deep')
    expect(light.length + deep.length).toBe(WALLPAPERS.length)
    expect(light.every((spec) => groupOf(spec.tone) === 'light')).toBe(true)
    expect(deep.every((spec) => spec.tone === 'deep')).toBe(true)
    expect(filterWallpapers('all')).toHaveLength(WALLPAPERS.length)
  })

  it('nextInPool wraps and starts from the first item when the current is not in the pool', () => {
    const pool = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(nextInPool(pool, 'a')?.id).toBe('b')
    expect(nextInPool(pool, 'c')?.id).toBe('a')
    expect(nextInPool(pool, 'zzz')?.id).toBe('a')
    expect(nextInPool(pool, null)?.id).toBe('a')
    expect(nextInPool([], 'a')).toBeNull()
  })

  it('randomFromPool never repeats the current when it has a choice', () => {
    const pool = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
    expect(randomFromPool(pool, 'a', () => 0)?.id).toBe('b')
    expect(randomFromPool(pool, 'b', () => 0.999)?.id).toBe('c')
    expect(randomFromPool([{ id: 'only' }], 'only')?.id).toBe('only')
    expect(randomFromPool([], 'a')).toBeNull()
  })
})
