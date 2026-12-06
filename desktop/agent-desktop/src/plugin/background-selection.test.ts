import { describe, expect, it } from 'vitest'
import { effectiveBackground, normalizeBackground } from './background-selection'
import type { BackgroundSelection } from './types'

const BASE: BackgroundSelection = { pluginId: 'wallpaper', imageId: 'aurora', scrim: 'mid' }

describe('normalizeBackground', () => {
  it('keeps a valid selection and its optional fields including opacity', () => {
    expect(
      normalizeBackground({
        ...BASE,
        fit: 'tile',
        motion: 'drift',
        position: '20% 40%',
        opacity: 0.65,
      }),
    ).toEqual({ ...BASE, fit: 'tile', motion: 'drift', position: '20% 40%', opacity: 0.65 })
    expect(normalizeBackground({ ...BASE, opacity: 0 })?.opacity).toBe(0.05)
    expect(normalizeBackground({ ...BASE, opacity: 1.5 })?.opacity).toBe(1)
    expect(normalizeBackground({ ...BASE, opacity: Number.NaN })?.opacity).toBeUndefined()
  })

  it('rejects values that would break the scrim or the CSS url', () => {
    expect(normalizeBackground(null)).toBeNull()
    expect(normalizeBackground('x')).toBeNull()
    expect(normalizeBackground({ ...BASE, pluginId: '' })).toBeNull()
    expect(normalizeBackground({ ...BASE, imageId: '' })).toBeNull()
    expect(normalizeBackground({ ...BASE, scrim: 'solid' })).toBeNull()
  })

  it('drops unknown fit/motion and unsafe positions instead of passing them through', () => {
    expect(
      normalizeBackground({
        ...BASE,
        fit: 'stretch',
        motion: 'spin',
        position: 'url(javascript:alert(1))',
      }),
    ).toEqual(BASE)
    expect(normalizeBackground({ ...BASE, position: 'center' })?.position).toBe('center')
    expect(normalizeBackground({ ...BASE, position: 'left top' })?.position).toBe('left top')
    expect(normalizeBackground({ ...BASE, position: 'top' })?.position).toBe('top')
    expect(normalizeBackground({ ...BASE, position: 'x'.repeat(80) })?.position).toBeUndefined()
  })
})

describe('effectiveBackground', () => {
  it('prefers selection overrides over image defaults', () => {
    const image = {
      id: 'a',
      label: 'A',
      url: 'data:image/svg+xml,%3Csvg%2F%3E',
      fit: 'contain' as const,
    }
    expect(effectiveBackground(BASE, image)).toEqual({
      fit: 'contain',
      motion: 'none',
      position: 'center',
      tileSize: '640px',
      opacity: 1,
    })
    expect(effectiveBackground({ ...BASE, fit: 'tile', opacity: 0.42 }, image)).toMatchObject({
      fit: 'tile',
      tileSize: '640px',
      opacity: 0.42,
    })
  })

  it('anchors tiled images at the corner unless a position was chosen', () => {
    const image = { id: 'a', label: 'A', url: 'x', fit: 'tile' as const }
    expect(effectiveBackground(null, image).position).toBe('0 0')
    expect(effectiveBackground({ ...BASE, position: '20% 30%' }, image).position).toBe('20% 30%')
  })

  it('uses an image tileSize when it provides one', () => {
    const image = { id: 'pattern', label: 'P', url: 'x', fit: 'tile' as const, tileSize: '96px' }
    expect(effectiveBackground(null, image).tileSize).toBe('96px')
  })
})
