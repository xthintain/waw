// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getHolographicUi,
  openPluginSettings,
  openPopover,
  resetHolographicUi,
} from './agent/holographic-ui-store'
import { App } from './App'
import { RequestDialog } from './components/RequestDialog'
import { confirmRequest, getDialogRequest, resolveDialog } from './lib/dialog-request'
import { CapabilitiesPopover } from './overlays/capabilities/CapabilitiesPopover'
import { registerPlugin } from './plugin/registry'
import { DesktopProvider, useDesktop } from './store'
import type { DesktopApi } from './store/api'

function Harness({ onReady }: { onReady: (api: DesktopApi) => void }) {
  const api = useDesktop()
  useEffect(() => {
    onReady(api)
  }, [api, onReady])
  return null
}

function renderShell() {
  let latest!: DesktopApi
  const utils = render(
    <DesktopProvider>
      <Harness
        onReady={(api) => {
          latest = api
        }}
      />
      <App />
    </DesktopProvider>,
  )
  return { ...utils, api: () => latest }
}

function extractZIndex(cssPath: string, selector: string): number {
  const text = readFileSync(resolve(process.cwd(), cssPath), 'utf8')
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = text.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`, 's'))
  if (!match) {
    throw new Error(`Missing z-index for ${selector} in ${cssPath}`)
  }
  return Number(match[1])
}

beforeEach(() => {
  vi.stubEnv('VITE_DESKTOP_DEMO', '1')
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      writable: true,
      configurable: true,
      value: vi.fn(),
    })
  }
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
  if (typeof globalThis.fetch !== 'function') {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })))
  } else {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
  }
})

afterEach(() => {
  while (getDialogRequest() !== null) {
    resolveDialog(null)
  }
  cleanup()
  resetHolographicUi()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('overlay z-index ladder', () => {
  it('enforces modal < palette/bgt < hitl < request < parallel', () => {
    const modal = extractZIndex('src/styles/dialogs.css', '.modal-back')
    const palette = extractZIndex('src/overlays/command-palette.css', '.palette-back')
    const bgt = extractZIndex('src/overlays/background-tasks.css', '.bgt-panel')
    const hitl = extractZIndex('src/overlays/hitl.css', '.hitl-back')
    const request = extractZIndex('src/styles/dialogs.css', '.request-back')
    const parallel = extractZIndex('src/overlays/parallel.css', '.parallel-back')

    expect(modal).toBe(70)
    expect(palette).toBe(72)
    expect(bgt).toBe(72)
    expect(hitl).toBe(75)
    expect(request).toBe(78)
    expect(parallel).toBe(80)

    expect(modal).toBeLessThan(palette)
    expect(palette).toBe(bgt)
    expect(bgt).toBeLessThan(hitl)
    expect(hitl).toBeLessThan(request)
    expect(request).toBeLessThan(parallel)
  })
})

describe('RequestDialog focus and Escape handling', () => {
  it('focuses Cancel on danger confirm and cancels on Escape from inside or outside the modal', async () => {
    const { container } = render(
      <div>
        <button type="button" data-testid="outside">
          outside
        </button>
        <RequestDialog />
      </div>,
    )

    const outside = container.querySelector('[data-testid="outside"]') as HTMLButtonElement
    const bubbleListener = vi.fn()
    window.addEventListener('keydown', bubbleListener)

    try {
      let firstAnswer!: Promise<boolean>
      act(() => {
        firstAnswer = confirmRequest({
          title: '删除会话',
          body: '不可恢复',
          danger: true,
          cancelLabel: '取消',
          confirmLabel: '删除',
        })
      })

      const cancelBtn = container.querySelector(
        '.modal-actions .btn:not(.solid)',
      ) as HTMLButtonElement
      expect(cancelBtn).not.toBeNull()
      expect(document.activeElement).toBe(cancelBtn)

      // Escape pressed while focused on Cancel resolves to false and stops propagation.
      act(() => {
        cancelBtn.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      await expect(firstAnswer).resolves.toBe(false)
      expect(bubbleListener).not.toHaveBeenCalled()

      // Escape pressed while focus sits outside the modal still resolves and stops propagation.
      let secondAnswer!: Promise<boolean>
      act(() => {
        secondAnswer = confirmRequest({
          title: '再次删除',
          danger: true,
          cancelLabel: '取消',
          confirmLabel: '删除',
        })
      })
      outside.focus()
      expect(document.activeElement).toBe(outside)

      act(() => {
        outside.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        )
      })
      await expect(secondAnswer).resolves.toBe(false)
      expect(bubbleListener).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', bubbleListener)
    }
  })
})

describe('HelpPanel Escape priority', () => {
  it('yields Escape to CommandPalette before closing via provider global handler', () => {
    const { container, api } = renderShell()

    act(() => {
      api().dispatch({ type: 'dialog', dialog: 'help' })
      api().dispatch({ type: 'palette', open: true })
    })

    expect(container.querySelector('.help-panel')).not.toBeNull()
    expect(container.querySelector('.palette')).not.toBeNull()

    // First Escape closes CommandPalette only; HelpPanel must not bypass and close itself.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.palette')).toBeNull()
    expect(container.querySelector('.help-panel')).not.toBeNull()

    // Second Escape closes HelpPanel via provider.tsx.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.help-panel')).toBeNull()
  })
})

describe('CapabilitiesPopover ThemeSelect interaction', () => {
  it('keeps popover open on .theme-select-menu mousedown and closes menu when clicking popover blank space', () => {
    const pluginId = 'test.cap.select'
    const unregister = registerPlugin({
      id: pluginId,
      name: 'Test Select Plugin',
      version: '1.0.0',
      description: 'test',
      settingsSections: [
        {
          pluginId,
          title: '测试下拉插件',
          fields: [
            {
              id: 'mode',
              kind: 'select',
              label: '模式',
              default: 'a',
              options: [
                { value: 'a', label: '选项 A' },
                { value: 'b', label: '选项 B' },
              ],
            },
          ],
        },
      ],
    })

    try {
      const { container } = render(
        <DesktopProvider>
          <CapabilitiesPopover />
        </DesktopProvider>,
      )

      act(() => {
        openPopover('capabilities')
        openPluginSettings(pluginId)
      })

      const popover = container.querySelector('.cap-popover') as HTMLElement
      expect(popover).not.toBeNull()

      const trigger = popover.querySelector('.theme-select-trigger') as HTMLButtonElement
      expect(trigger).not.toBeNull()
      fireEvent.click(trigger)

      const menu = document.body.querySelector('.theme-select-menu') as HTMLElement
      expect(menu).not.toBeNull()

      // Even a bubbling mousedown originating inside .theme-select-menu must not close the popover.
      fireEvent.mouseDown(menu)
      expect(getHolographicUi().activePopover).toBe('capabilities')

      // Clicking blank space inside .cap-popover bubbles to document so ThemeSelect closes,
      // while CapabilitiesPopover remains open.
      const head = popover.querySelector('.cap-popover-head') as HTMLElement
      fireEvent.mouseDown(head)
      expect(document.body.querySelector('.theme-select-menu')).toBeNull()
      expect(getHolographicUi().activePopover).toBe('capabilities')
    } finally {
      unregister()
    }
  })
})
