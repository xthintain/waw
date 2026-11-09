import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDesktopExtras } from './backend/extras'
import { getBackgroundImages, getPlugins, removePlugin, resolveBackground } from './registry'
import type { BackgroundSelection } from './types'

const PLUGIN = 'wallpaper-test'
const IMAGE = 'data:image/svg+xml,%3Csvg%2F%3E'

function makeHost() {
  let current: BackgroundSelection | null = null
  return {
    getBackground: () => current,
    setBackground: (next: BackgroundSelection | null) => {
      current = next
    },
    peek: () => current,
  }
}

afterEach(() => {
  for (const plugin of getPlugins()) removePlugin(plugin.id)
  vi.restoreAllMocks()
})

describe('background contribution', () => {
  it('adds images and lets the renderer resolve a selection', () => {
    const host = makeHost()
    const extras = createDesktopExtras(PLUGIN, host)
    extras.backgrounds.add([
      { id: 'a', label: 'A', url: IMAGE, fit: 'cover', motion: 'drift', position: 'center' },
      { id: 'b', label: 'B', url: IMAGE },
    ])
    const images = getBackgroundImages()
    expect(images.map((image) => image.id)).toEqual(['a', 'b'])
    expect(images[0]).toMatchObject({
      pluginId: PLUGIN,
      pluginName: PLUGIN,
      motion: 'drift',
      position: 'center',
    })

    const selection: BackgroundSelection = { pluginId: PLUGIN, imageId: 'a', scrim: 'mid' }
    host.setBackground(selection)
    expect(resolveBackground(selection, images)?.label).toBe('A')
    expect(resolveBackground({ ...selection, imageId: 'gone' }, images)).toBeNull()
  })

  it('upserts by id instead of accumulating stale copies', () => {
    const extras = createDesktopExtras(PLUGIN, makeHost())
    extras.backgrounds.add([{ id: 'a', label: '旧', url: IMAGE }])
    extras.backgrounds.add([{ id: 'a', label: '新', url: `${IMAGE}%20` }])
    const images = getBackgroundImages()
    expect(images).toHaveLength(1)
    expect(images[0]?.label).toBe('新')
  })

  it('removes an image and clears the selection only when it was showing', () => {
    const host = makeHost()
    const extras = createDesktopExtras(PLUGIN, host)
    extras.backgrounds.add([
      { id: 'a', label: 'A', url: IMAGE },
      { id: 'b', label: 'B', url: IMAGE },
    ])

    host.setBackground({ pluginId: PLUGIN, imageId: 'b', scrim: 'weak' })
    extras.backgrounds.remove('a')
    expect(getBackgroundImages().map((image) => image.id)).toEqual(['b'])
    expect(host.peek()?.imageId).toBe('b')

    extras.backgrounds.remove('b')
    expect(getBackgroundImages()).toHaveLength(0)
    expect(host.peek()).toBeNull()
  })

  it('rejects URLs outside https/data/blob', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const extras = createDesktopExtras(PLUGIN, makeHost())
    extras.backgrounds.add([
      { id: 'bad', label: 'Bad', url: 'javascript:alert(1)' },
      { id: 'http', label: 'HTTP', url: 'http://example.com/a.png' },
      { id: 'html', label: 'HTML', url: 'data:text/html,<b>x</b>' },
      { id: 'ctrl', label: 'CTRL', url: 'https://example.com/a\nb.png' },
      { id: 'ok', label: 'OK', url: IMAGE },
    ])
    expect(getBackgroundImages().map((image) => image.id)).toEqual(['ok'])
    expect(spy).toHaveBeenCalled()
  })

  it('keeps app-relative assets but not protocol-relative ones', () => {
    // The built-in photo wallpapers ship in `public/` and are registered as
    // `/wallpapers/x.jpg`; a scheme-only check dropped them from the gallery.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const extras = createDesktopExtras(PLUGIN, makeHost())
    extras.backgrounds.add([
      { id: 'local', label: 'Local', url: '/wallpapers/gothic-rose.jpg' },
      { id: 'proto', label: 'Proto', url: '//evil.example/a.png' },
      { id: 'backslash', label: 'Backslash', url: '/\\evil.example/a.png' },
    ])
    expect(getBackgroundImages().map((image) => image.id)).toEqual(['local'])
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('takes every contribution back when the plugin is removed', () => {
    const extras = createDesktopExtras(PLUGIN, makeHost())
    extras.backgrounds.add([{ id: 'a', label: 'A', url: IMAGE }])
    extras.command({ id: `${PLUGIN}.x`, label: 'X', run: () => {} })
    extras.settingsSection({ title: '壁纸', fields: [] })
    expect(getPlugins()).toHaveLength(1)
    removePlugin(PLUGIN)
    expect(getPlugins()).toHaveLength(0)
    expect(getBackgroundImages()).toHaveLength(0)
  })
})
