import { describe, expect, it } from 'vitest'
import {
  computeOpacityLayers,
  extractFrameLayers,
  extractFrameWash,
  extractWashAlpha,
  readWallpaperOpacity,
  themeDefaultVisibility,
  writeWallpaperOpacity,
} from './wallpaper-opacity'
import { GLASS, NOIR } from './wallpaper-theme-dark'
import { PAPER } from './wallpaper-theme-light-warm'
import { SAKURA_CRIMSON } from './wallpaper-theme-gallery-light'
import { THEMES } from './wallpaper-themes'
import type { KeyValueStore } from './wallpaper-store'

function memoryStore(): KeyValueStore {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  }
}

describe('wallpaper optical opacity model', () => {
  it('extracts wash gradients and alpha accurately from theme frame CSS', () => {
    expect(extractFrameWash(PAPER.wallpaper.frame)).toBe(
      'linear-gradient(180deg, rgba(250,247,240,.55), rgba(242,236,225,.72))',
    )
    expect(extractWashAlpha(PAPER.wallpaper.frame)).toBeCloseTo(0.635, 3)
    expect(extractWashAlpha(PAPER.wallpaper.chat)).toBeCloseTo(0.83, 3)
  })

  it('computes honest non-100% default visibility for themes and core scrims', () => {
    const paperVis = themeDefaultVisibility(PAPER)
    const sakuraVis = themeDefaultVisibility(SAKURA_CRIMSON)
    const glassVis = themeDefaultVisibility(GLASS)

    expect(paperVis).toBeGreaterThanOrEqual(0.06)
    expect(paperVis).toBeLessThan(0.2)
    expect(sakuraVis).toBeGreaterThan(paperVis)
    expect(sakuraVis).toBeLessThan(0.25)
    expect(glassVis).toBeGreaterThan(sakuraVis)
    expect(glassVis).toBeLessThan(0.35)

    expect(themeDefaultVisibility(null, 'weak')).toBe(0.18)
    expect(themeDefaultVisibility(null, 'mid')).toBe(0.34)
    expect(themeDefaultVisibility(null, 'strong')).toBe(0.5)
  })

  it('maps 0%, theme default, and 100% onto imgOpacity and washScale smoothly', () => {
    const d = 0.2
    expect(computeOpacityLayers(0, d)).toEqual({ imgOpacity: 0, washScale: 1 })
    expect(computeOpacityLayers(0.1, d)).toEqual({ imgOpacity: 0.5, washScale: 1 })
    expect(computeOpacityLayers(d, d)).toEqual({ imgOpacity: 1, washScale: 1 })
    expect(computeOpacityLayers(0.6, d)).toEqual({ imgOpacity: 1, washScale: 0.5 })
    expect(computeOpacityLayers(1, d)).toEqual({ imgOpacity: 1, washScale: 0 })
  })

  it('keeps non-normal blend helper layers (e.g. NOIR saturation) with the image layer', () => {
    const split = extractFrameLayers(NOIR.wallpaper.frame, NOIR.wallpaper.blend)
    expect(split.image).toContain('linear-gradient(#8a8a8a, #8a8a8a)')
    expect(split.image).toContain('var(--waw-wallpaper-image, none)')
    expect(split.imageBlend).toBe('saturation, normal')
    expect(split.wash).not.toContain('#8a8a8a')
    expect(split.wash).toContain('radial-gradient')
  })

  it('gives every shipped theme a realistic non-100% default visibility', () => {
    for (const theme of THEMES) {
      const vis = themeDefaultVisibility(theme)
      expect(vis, theme.id).toBeGreaterThanOrEqual(0.06)
      expect(vis, theme.id).toBeLessThan(0.6)
      const split = extractFrameLayers(theme.wallpaper.frame, theme.wallpaper.blend)
      expect(split.image, theme.id).toContain('var(--waw-wallpaper-image')
      expect(split.wash, theme.id).not.toContain('var(--waw-wallpaper-image')
    }
  })

  it('persists and clears per-wallpaper opacity overrides', () => {
    const store = memoryStore()
    expect(readWallpaperOpacity('paper', store)).toBeNull()
    writeWallpaperOpacity('paper', 0.62, store)
    expect(readWallpaperOpacity('paper', store)).toBe(0.62)
    writeWallpaperOpacity('paper', 1.4, store)
    expect(readWallpaperOpacity('paper', store)).toBe(1)
    writeWallpaperOpacity('paper', null, store)
    expect(readWallpaperOpacity('paper', store)).toBeNull()
  })
})
