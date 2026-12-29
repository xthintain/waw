// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getHolographicUi,
  openPopover,
  openWorkshop,
  resetHolographicUi,
} from '../../agent/holographic-ui-store'
import type { RegisteredBackground } from '../../plugin/registry'
import type { DesktopPlugin } from '../../plugin/types'
import {
  LOCAL_KEY,
  THEME_BINDINGS_KEY,
  readThemeBindings,
  writeThemeBindings,
} from '../../plugins/wallpaper-store'
import { EMPTY_BINDINGS, NOIR, PAPER, THEME_NONE, bindTheme } from '../../plugins/wallpaper-themes'
import type { BackgroundSelection } from '../../types'

const mockState = vi.hoisted(() => ({
  background: null as BackgroundSelection | null,
  images: [] as RegisteredBackground[],
  plugins: [] as DesktopPlugin[],
  dispatch: vi.fn(),
}))

vi.mock('../../store', () => ({
  useDesktop: () => ({
    state: { background: mockState.background },
    images: mockState.images,
    plugins: mockState.plugins,
    dispatch: mockState.dispatch,
  }),
}))

vi.mock('../../components/settings/TypographyPanel', () => ({
  TypographyPanel: () => <div data-testid="typography-panel" />,
}))

vi.mock('../../components/settings/PluginSection', () => ({
  PluginSection: ({ contribution }: { contribution: { pluginId: string; title: string } }) => (
    <div data-testid={`plugin-section-${contribution.pluginId}`}>{contribution.title}</div>
  ),
}))

import { WallpaperPopover } from './WallpaperPopover'
import { WallpaperWorkshop } from './WallpaperWorkshop'

function createMemoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear() {
      data.clear()
    },
    getItem(key) {
      return data.get(key) ?? null
    },
    key(index) {
      return [...data.keys()][index] ?? null
    },
    removeItem(key) {
      data.delete(key)
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
  }
}

const LOCAL_IMG: RegisteredBackground = {
  pluginId: 'wallpaper',
  pluginName: '壁纸',
  id: 'local-abc123',
  label: '我的本地壁纸',
  url: 'https://example.com/local.jpg',
}

const BUILTIN_IMG: RegisteredBackground = {
  pluginId: 'wallpaper',
  pluginName: '壁纸',
  id: PAPER.wallpaperId,
  label: '纸感默认图',
  url: 'https://example.com/paper.jpg',
  tone: 'light',
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage())
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  }
  resetHolographicUi()
  mockState.background = null
  mockState.images = [BUILTIN_IMG, LOCAL_IMG]
  mockState.plugins = []
  mockState.dispatch = vi.fn()
})

afterEach(() => {
  cleanup()
  resetHolographicUi()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('WallpaperPopover', () => {
  it('recognizes local- prefix images using the local group theme binding', () => {
    writeThemeBindings(
      bindTheme(
        bindTheme(EMPTY_BINDINGS, { kind: 'group', group: 'light' }, PAPER.id),
        { kind: 'group', group: 'local' },
        NOIR.id,
      ),
    )
    mockState.background = {
      pluginId: LOCAL_IMG.pluginId,
      imageId: LOCAL_IMG.id,
      scrim: 'mid',
    }

    openPopover('wallpaper')
    const { container } = render(<WallpaperPopover />)

    const trigger = container.querySelector('.theme-select-trigger') as HTMLButtonElement
    expect(trigger.textContent).toContain(NOIR.label)
  })

  it('does not stopPropagation on mousedown inside the popover so ThemeSelect closes', () => {
    mockState.background = {
      pluginId: BUILTIN_IMG.pluginId,
      imageId: BUILTIN_IMG.id,
      scrim: 'mid',
    }

    openPopover('wallpaper')
    const { container } = render(<WallpaperPopover />)

    const trigger = container.querySelector('.theme-select-trigger') as HTMLButtonElement
    fireEvent.mouseDown(trigger)
    fireEvent.click(trigger)
    expect(document.body.querySelector('.theme-select-menu')).not.toBeNull()

    const head = container.querySelector('.wp-popover-head') as HTMLElement
    const mousedownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    const stoppedSpy = vi.spyOn(mousedownEvent, 'stopPropagation')
    act(() => {
      head.dispatchEvent(mousedownEvent)
    })

    expect(stoppedSpy).not.toHaveBeenCalled()
    expect(document.body.querySelector('.theme-select-menu')).toBeNull()
    expect(getHolographicUi().activePopover).toBe('wallpaper')
  })

  it('refreshes displayed theme binding on window StorageEvent for bindings, local, and null keys', () => {
    mockState.background = {
      pluginId: BUILTIN_IMG.pluginId,
      imageId: BUILTIN_IMG.id,
      scrim: 'mid',
    }

    openPopover('wallpaper')
    const { container } = render(<WallpaperPopover />)

    const trigger = container.querySelector('.theme-select-trigger') as HTMLButtonElement

    // 1. THEME_BINDINGS_KEY
    writeThemeBindings(
      bindTheme(EMPTY_BINDINGS, { kind: 'image', imageId: BUILTIN_IMG.id }, NOIR.id),
    )
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: THEME_BINDINGS_KEY }))
    })
    expect(trigger.textContent).toContain(NOIR.label)

    // 2. LOCAL_KEY
    writeThemeBindings(
      bindTheme(EMPTY_BINDINGS, { kind: 'image', imageId: BUILTIN_IMG.id }, PAPER.id),
    )
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: LOCAL_KEY }))
    })
    expect(trigger.textContent).toContain(PAPER.label)

    // 3. key === null (storage.clear())
    localStorage.clear()
    writeThemeBindings(
      bindTheme(EMPTY_BINDINGS, { kind: 'image', imageId: BUILTIN_IMG.id }, THEME_NONE),
    )
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
    })
    expect(trigger.textContent).toContain('不使用主题')
  })

  it('handles solid mode without showing default theme swatches and labels preset clearly', () => {
    writeThemeBindings(bindTheme(EMPTY_BINDINGS, { kind: 'default' }, NOIR.id))
    mockState.background = null

    openPopover('wallpaper')
    const { container } = render(<WallpaperPopover />)

    expect(container.textContent).toContain('预设主题（含壁纸）')
    const trigger = container.querySelector('.theme-select-trigger') as HTMLButtonElement
    expect(trigger.textContent).toContain('不使用主题')
    expect(container.querySelector('.wp-preset-swatches')).toBeNull()

    // Selecting a preset theme from solid mode switches to that theme and its wallpaper.
    fireEvent.mouseDown(trigger)
    fireEvent.click(trigger)
    const paperOption = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('.theme-select-menu button[role="option"]'),
    ).find((btn) => btn.textContent?.trim() === PAPER.label)
    expect(paperOption).toBeDefined()
    fireEvent.mouseDown(paperOption!)

    expect(mockState.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'background',
        background: expect.objectContaining({
          pluginId: BUILTIN_IMG.pluginId,
          imageId: BUILTIN_IMG.id,
        }),
      }),
    )
  })

  it('requires two-step confirmation for resetPresetThemes and auto-resets after 3s', () => {
    vi.useFakeTimers()
    writeThemeBindings(bindTheme(EMPTY_BINDINGS, { kind: 'default' }, NOIR.id))
    mockState.background = {
      pluginId: BUILTIN_IMG.pluginId,
      imageId: BUILTIN_IMG.id,
      scrim: 'mid',
    }

    const storageSpy = vi.spyOn(window, 'dispatchEvent')
    openPopover('wallpaper')
    const { container } = render(<WallpaperPopover />)

    const resetBtn = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>('.wp-zoom-reset')).find(
        (b) => b.textContent === '还原默认' || b.textContent === '确认还原？',
      )!

    // First click enters confirm state without clearing bindings.
    fireEvent.click(resetBtn())
    expect(resetBtn().textContent).toBe('确认还原？')
    expect(readThemeBindings().default).toBe(NOIR.id)

    // Auto-resets after 3s if user does not confirm.
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(resetBtn().textContent).toBe('还原默认')
    expect(readThemeBindings().default).toBe(NOIR.id)

    // Confirming with two clicks clears bindings and notifies storage listeners.
    fireEvent.click(resetBtn())
    expect(resetBtn().textContent).toBe('确认还原？')
    fireEvent.click(resetBtn())
    expect(resetBtn().textContent).toBe('还原默认')
    expect(readThemeBindings().default).toBeNull()
    expect(
      storageSpy.mock.calls.some(
        ([evt]) => evt instanceof StorageEvent && evt.key === THEME_BINDINGS_KEY,
      ),
    ).toBe(true)
  })

  it('escapes quotes in backgroundImage URLs using JSON.stringify', () => {
    const quotedUrl = 'https://example.com/a"b)c.jpg'
    mockState.images = [
      {
        pluginId: 'wallpaper',
        pluginName: '壁纸',
        id: 'quoted-img',
        label: '含引号壁纸',
        url: quotedUrl,
      },
    ]

    openPopover('wallpaper')
    const html = renderToStaticMarkup(<WallpaperPopover />)

    expect(html).toContain('url(&quot;https://example.com/a\\&quot;b)c.jpg&quot;)')
  })
})

describe('WallpaperWorkshop', () => {
  it('closes only when clicking the backdrop, not inside .wp-workshop', () => {
    openWorkshop('wallpaper')
    const { container } = render(<WallpaperWorkshop />)

    const dialog = container.querySelector('.wp-workshop') as HTMLElement
    const backdrop = container.querySelector('.wp-workshop-back') as HTMLElement

    fireEvent.mouseDown(dialog)
    expect(getHolographicUi().activeWorkshop).toBe('wallpaper')

    fireEvent.mouseDown(backdrop)
    expect(getHolographicUi().activeWorkshop).toBeNull()
  })

  it('renders fallback gallery when no wallpaper plugin section with render exists, and aligns scrim labels', () => {
    mockState.plugins = []
    openWorkshop('wallpaper')
    const { container } = render(<WallpaperWorkshop />)

    expect(container.querySelector('.wp-gallery-sec')).not.toBeNull()
    const scrimGroup = container.querySelector('div[aria-label="背景遮罩"]') as HTMLElement
    expect(Array.from(scrimGroup.querySelectorAll('button')).map((b) => b.textContent)).toEqual([
      '柔和',
      '平衡',
      '清晰',
    ])
  })

  it('omits duplicate .wp-gallery-sec when wallpaper plugin provides a rendered section', () => {
    mockState.plugins = [
      {
        id: 'wallpaper',
        name: '壁纸',
        settingsSections: [
          {
            pluginId: 'wallpaper',
            title: '壁纸画廊',
            fields: [],
            render: () => <div>插件画廊</div>,
          },
        ],
      },
    ]

    openWorkshop('wallpaper')
    const { container } = render(<WallpaperWorkshop />)

    expect(container.querySelector('[data-testid="plugin-section-wallpaper"]')).not.toBeNull()
    expect(container.querySelector('.wp-gallery-sec')).toBeNull()
  })

  it('escapes quotes in workshop preview and gallery backgroundImage URLs', () => {
    const quotedUrl = 'https://example.com/w"x)y.jpg'
    mockState.images = [
      {
        pluginId: 'wallpaper',
        pluginName: '壁纸',
        id: 'quoted-ws',
        label: '工坊引号图',
        url: quotedUrl,
      },
    ]
    mockState.background = {
      pluginId: 'wallpaper',
      imageId: 'quoted-ws',
      scrim: 'mid',
    }

    openWorkshop('wallpaper')
    const html = renderToStaticMarkup(<WallpaperWorkshop />)

    const expected = 'url(&quot;https://example.com/w\\&quot;x)y.jpg&quot;)'
    expect(html.split(expected).length - 1).toBe(2)
  })
})
