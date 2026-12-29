import { describe, expect, it } from 'vitest'
import { extractFrameLayers } from './wallpaper-opacity'
import {
  DEFAULT_THEME_ID,
  THEMES,
  THEME_NONE,
  bindTheme,
  groupForImage,
  isThemeBindingValue,
  normalizeBindings,
  pruneImageBindings,
  resolveTheme,
  themeById,
} from './wallpaper-themes'
import { THEME_KEYS, themeCss, wallpaperVarCss } from './wallpaper-theme-css'

describe('theme catalogue', () => {
  it('ships a closed set with unique ids and a valid default', () => {
    expect(THEMES).toHaveLength(21)
    expect(new Set(THEMES.map((theme) => theme.id)).size).toBe(THEMES.length)
    expect(THEMES.map((theme) => theme.id)).toContain(DEFAULT_THEME_ID)
    for (const theme of THEMES) {
      expect(theme.mode === 'light' || theme.mode === 'dark').toBe(true)
      expect(theme.label.length).toBeGreaterThan(0)
      expect(theme.wallpaper.frame).toContain('var(--waw-wallpaper-image')
      expect(theme.fonts.sans.length).toBeGreaterThan(0)
      expect(theme.fonts.heading.length).toBeGreaterThan(0)
      expect(theme.fonts.mono.length).toBeGreaterThan(0)
      expect(theme.ui.accent).toMatch(/^#|rgba?\(/)
      expect(theme.settings.card.length).toBeGreaterThan(0)
    }
  })

  it('ships a light family tuned for white-background photographs', () => {
    const light = THEMES.filter((theme) => theme.mode === 'light')
    const dark = THEMES.filter((theme) => theme.mode === 'dark')
    expect(light.length).toBeGreaterThanOrEqual(8)
    expect(dark.length).toBeGreaterThanOrEqual(3)
    const ids = new Set(light.map((theme) => theme.id))
    for (const id of [
      'paper',
      'porcelain',
      'daylight',
      'blossom',
      'meadow',
      'lagoon',
      'apricot',
      'graphite',
    ]) {
      expect(ids.has(id)).toBe(true)
    }
    // The white-friendly themes must use a COLOURED, LOW-opacity veil:
    // a high-opacity white wash would erase a white-background photograph.
    for (const theme of light.filter((row) =>
      ['daylight', 'blossom', 'meadow', 'lagoon', 'apricot', 'graphite'].includes(row.id),
    )) {
      const alphas = [...theme.wallpaper.chat.matchAll(/,\s*\.(\d+)\)/g)].map((match) =>
        Number(`0.${match[1]}`),
      )
      expect(alphas.length).toBeGreaterThan(0)
      expect(Math.max(...alphas)).toBeLessThan(0.7)
    }
  })

  it('gives each theme a genuinely different font/UI bundle', () => {
    const fontSignatures = new Set(
      THEMES.map(
        (theme) =>
          `${theme.fonts.sans}|${theme.fonts.heading}|${theme.fonts.size}|${theme.fonts.headWeight}`,
      ),
    )
    const uiSignatures = new Set(
      THEMES.map((theme) => `${theme.wallpaper.frame}|${theme.ui.accent}|${theme.ui.radiusChat}`),
    )
    expect(fontSignatures.size).toBeGreaterThanOrEqual(8)
    expect(uiSignatures.size).toBe(THEMES.length)
  })

  it('resolves ids and rejects the sentinel/unknown values', () => {
    expect(themeById('paper')?.id).toBe('paper')
    expect(themeById(THEME_NONE)).toBeNull()
    expect(themeById('nope')).toBeNull()
    expect(isThemeBindingValue('glass')).toBe(true)
    expect(isThemeBindingValue(THEME_NONE)).toBe(true)
    expect(isThemeBindingValue('nope')).toBe(false)
  })
})

describe('theme CSS generation', () => {
  it('emits four non-empty sheets that use the theme values and shared image var', () => {
    for (const theme of THEMES) {
      const sheets = themeCss(theme)
      expect(Object.keys(sheets)).toEqual(['chrome', 'bubbles', 'font', 'settings'])
      for (const key of THEME_KEYS) expect(sheets).toHaveProperty(key.split('-').pop())
      const frameLayers = extractFrameLayers(theme.wallpaper.frame, theme.wallpaper.blend)
      expect(sheets.chrome).toContain(frameLayers.image)
      expect(sheets.chrome).toContain(frameLayers.wash)
      expect(sheets.chrome).toContain('--waw-wp-img-opacity')
      expect(sheets.chrome).toContain('--waw-wp-wash-scale')
      expect(sheets.chrome).toContain(theme.ui.accent)
      expect(sheets.chrome).toContain(`--accent-ink: ${theme.ui.accentInk}`)
      expect(sheets.chrome).toContain(`--warn: ${theme.ui.warn}`)
      const ambientThinkMatch = sheets.chrome.match(
        /\.desk \.chat-page \.think-batch\[data-style='ambient'\],\s*\.desk \.chat-page \.think-card\[data-style='ambient'\]\s*\{([^}]*)\}/,
      )
      expect(ambientThinkMatch).not.toBeNull()
      expect(ambientThinkMatch?.[1]).toContain('border-left: 2px solid')
      expect(ambientThinkMatch?.[1]).toContain(theme.ui.thinkBg)
      expect(sheets.chrome).toContain(`--scrollbar-radius: ${theme.ui.radiusPill}`)
      expect(sheets.chrome).toContain(`--scrollbar-ink: ${theme.ui.codeInk}`)
      expect(sheets.chrome).toContain(':where(.desk) *::-webkit-scrollbar')
      expect(sheets.chrome).toContain('scrollbar-width: auto')
      expect(sheets.bubbles).toContain('background: transparent')
      expect(sheets.font).toContain(theme.fonts.sans)
      expect(sheets.settings).toContain(theme.settings.card)
      expect(sheets.settings).toContain(`--scrollbar-radius: ${theme.ui.radiusPill}`)
      expect(sheets.settings).toContain(':where(.desk .settings-card) *::-webkit-scrollbar')
      expect(sheets.settings).toContain(
        ':where(body:has(.settings-card) .theme-select-menu)::-webkit-scrollbar',
      )
      // The image data URL is never embedded per theme.
      expect(sheets.chrome).not.toContain('data:image')
    }
  })

  it('maps fit to background size/repeat without touching the image bytes', () => {
    const url = 'data:image/png;base64,AAAA'
    expect(wallpaperVarCss(url, 'cover')).toContain('--waw-wallpaper-size: cover')
    expect(wallpaperVarCss(url, 'contain')).toContain('--waw-wallpaper-size: contain')
    expect(wallpaperVarCss(url, 'tile')).toContain('--waw-wallpaper-repeat: repeat')
    expect(wallpaperVarCss(url, 'cover')).toContain('url("data:image/png;base64,AAAA")')
  })
})

describe('theme binding resolution', () => {
  const bindings = normalizeBindings({
    version: 1,
    default: 'paper',
    groups: { deep: 'noir', local: THEME_NONE },
    images: { aurora: 'porcelain' },
  })

  it('prefers image, then column, then default, then fallback', () => {
    expect(resolveTheme(bindings, 'aurora', 'light')).toEqual({
      id: 'porcelain',
      source: 'image',
    })
    expect(resolveTheme(bindings, 'noir', 'deep')).toEqual({ id: 'noir', source: 'group' })
    expect(resolveTheme(bindings, 'dawn', 'light')).toEqual({ id: 'paper', source: 'default' })
    const empty = normalizeBindings(null)
    expect(resolveTheme(empty, 'dawn', 'light')).toEqual({
      id: DEFAULT_THEME_ID,
      source: 'fallback',
    })
  })

  it('treats an explicit none as a stop, not as inherit', () => {
    expect(resolveTheme(bindings, 'local-1', 'local')).toEqual({ id: null, source: 'group' })
    const perImage = normalizeBindings({ default: 'paper', images: { dawn: THEME_NONE } })
    expect(resolveTheme(perImage, 'dawn', 'light')).toEqual({ id: null, source: 'image' })
  })

  it('ignores unknown ids and keeps falling through', () => {
    const dirty = normalizeBindings({
      default: 'deleted-theme',
      groups: { light: 'deleted-theme' },
      images: { dawn: 'deleted-theme' },
    })
    expect(dirty).toEqual({ version: 1, default: null, groups: {}, images: {} })
    expect(resolveTheme(dirty, 'dawn', 'light').source).toBe('fallback')
  })

  it('derives the gallery column from tone, with local art winning', () => {
    expect(groupForImage({ tone: 'deep' }, false)).toBe('deep')
    expect(groupForImage({ tone: 'light' }, false)).toBe('light')
    expect(groupForImage({ tone: 'warm' }, false)).toBe('light')
    expect(groupForImage({ tone: 'cool' }, false)).toBe('light')
    expect(groupForImage({ tone: 'deep' }, true)).toBe('local')
    expect(groupForImage({}, false)).toBe('light')
  })
})

describe('binding edits and normalisation', () => {
  it('sets, clears and caps bindings without mutating the input', () => {
    const base = normalizeBindings(null)
    const one = bindTheme(base, { kind: 'image', imageId: 'aurora' }, 'paper')
    expect(one.images.aurora).toBe('paper')
    expect(base.images).toEqual({})
    const cleared = bindTheme(one, { kind: 'image', imageId: 'aurora' }, null)
    expect(cleared.images).toEqual({})
    const none = bindTheme(one, { kind: 'group', group: 'deep' }, THEME_NONE)
    expect(none.groups.deep).toBe(THEME_NONE)
    expect(bindTheme(none, { kind: 'default' }, 'noir').default).toBe('noir')
  })

  it('rejects prototype-polluting keys and unknown theme ids', () => {
    const raw = JSON.parse(
      '{"images":{"__proto__":"paper","constructor":"paper","ok":"paper","bad":"nope"}}',
    )
    const clean = normalizeBindings(raw)
    expect(clean.images).toEqual({ ok: 'paper' })
    expect(({} as Record<string, unknown>).paper).toBeUndefined()
  })

  it('prunes bindings for images that no longer exist', () => {
    const bindings = normalizeBindings({
      images: { aurora: 'paper', gone: 'noir' },
      groups: { light: 'glass' },
    })
    expect(pruneImageBindings(bindings, ['aurora'])).toEqual({
      version: 1,
      default: null,
      groups: { light: 'glass' },
      images: { aurora: 'paper' },
    })
  })
})
