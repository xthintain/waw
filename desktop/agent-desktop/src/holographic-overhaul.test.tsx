// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { StrictMode, useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getHolographicUi,
  openPluginSettings,
  openPopover,
  resetHolographicUi,
  toggleScrimChat,
} from './agent/holographic-ui-store'
import { closeNodeTree, nodeTreeUi, openNodeTree } from './agent/tree-store'
import { App } from './App'
import { matchesEvent } from './command/keys'
import { makeProject } from './fixtures'
import { NodeTreeVitals } from './overlays/nodetree/NodeTreeVitals'
import { ModeDock } from './sidebar/ModeDock'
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

beforeEach(() => {
  vi.stubEnv('VITE_DESKTOP_DEMO', '1')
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
  closeNodeTree()
  if (typeof globalThis.fetch !== 'function') {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })))
  } else {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
  }
})

afterEach(() => {
  cleanup()
  resetHolographicUi()
  closeNodeTree()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Desktop holographic & contextual UI overhaul', () => {
  it('renders zero permanent sidebars and no global settings button in standard mode', () => {
    const { container } = renderShell()

    expect(container.querySelector('.desk')).not.toBeNull()
    expect(container.querySelector('.standard .chat-page')).not.toBeNull()
    expect(container.querySelector('.nav')).toBeNull()
    expect(container.querySelector('.side-pane')).toBeNull()
    expect(container.querySelector('.dock-settings')).toBeNull()

    const dockRender = render(
      <DesktopProvider>
        <ModeDock />
      </DesktopProvider>,
    )
    expect(dockRender.container.querySelector('.dock-settings')).toBeNull()
    const dockButtons = Array.from(dockRender.container.querySelectorAll('button')).map((btn) =>
      (btn.getAttribute('aria-label') ?? btn.textContent ?? '').trim(),
    )
    expect(dockButtons.some((label) => label === '设置')).toBe(false)
  })

  it('keeps chat top silent during active tool runs and renders unboxed tool bars without ● dots', () => {
    const { container, api } = renderShell()

    act(() => {
      const desktop = api()
      const sessionId = desktop.session.id
      desktop.dispatch({ type: 'running', running: true, sessionId })
      desktop.dispatch({ type: 'run-phase', phase: 'tool', sessionId })
      desktop.dispatch({ type: 'assistant', sessionId, id: 'msg-run-1' })
      desktop.dispatch({
        type: 'tool',
        sessionId,
        tool: {
          id: 'tool-1',
          name: 'fs::read',
          description: '读取配置文件',
          args: '{"path":"package.json"}',
          status: 'running',
        },
      })
    })

    // Pillar 0: no top/composer status text line while a tool is running.
    expect(container.querySelector('.run-status')).toBeNull()

    const batch = container.querySelector('.tool-batch.is-run')
    expect(batch).not.toBeNull()
    expect(batch?.textContent ?? '').not.toContain('●')

    const batchHead = batch?.querySelector('.tool-batch-head') as HTMLButtonElement | null
    expect(batchHead).not.toBeNull()
    fireEvent.click(batchHead!)

    const card = container.querySelector('.tool-card.is-run')
    expect(card).not.toBeNull()
    expect(card?.textContent ?? '').not.toContain('●')

    // Terminal failure still renders a quiet single-line notice.
    act(() => {
      const desktop = api()
      const sessionId = desktop.session.id
      desktop.dispatch({ type: 'run-outcome', outcome: 'error', sessionId })
      desktop.dispatch({ type: 'running', running: false, sessionId })
      desktop.dispatch({ type: 'run-phase', phase: null, sessionId })
    })
    const errStatus = container.querySelector('.run-status[data-outcome="error"]')
    expect(errStatus).not.toBeNull()
  })

  it('routes all contextual anchors from Level 1 popovers to Level 2 workshops', () => {
    const { container } = renderShell()

    // 1. ModelPicker -> 打开模型与供应商设置… -> ModelPickerDialog (ModelsPanel)
    const modelTrigger = container.querySelector('.model-picker-trigger') as HTMLButtonElement
    expect(modelTrigger).not.toBeNull()
    fireEvent.click(modelTrigger)
    const modelSettingsBtn = container.querySelector(
      '.model-picker-settings-btn',
    ) as HTMLButtonElement
    expect(modelSettingsBtn).not.toBeNull()
    expect(modelSettingsBtn.textContent).toContain('打开模型与供应商设置…')
    fireEvent.click(modelSettingsBtn)
    expect(container.querySelector('.model-dialog-manage')).not.toBeNull()
    const modelCloseBtn = container.querySelector('.modal-actions .btn.ghost') as HTMLButtonElement
    fireEvent.click(modelCloseBtn)

    // 2. .thread-head .who-trigger -> WorkspacePopover -> ⤢ WorkspaceCenter
    const whoTrigger = container.querySelector('.thread-head .who-trigger') as HTMLButtonElement
    expect(whoTrigger).not.toBeNull()
    fireEvent.click(whoTrigger)
    const wsPopover = container.querySelector('.workspace-popover')
    expect(wsPopover).not.toBeNull()
    const wsExpand = wsPopover?.querySelector('button[aria-label="全屏详情"]') as HTMLButtonElement
    expect(wsExpand).not.toBeNull()
    fireEvent.click(wsExpand)
    expect(container.querySelector('.workspace-center')).not.toBeNull()
    fireEvent.click(
      container.querySelector('.workspace-center button[aria-label="关闭工作区中心"]')!,
    )

    // 3. WallpaperAnchor -> WallpaperPopover -> ⤢ WallpaperWorkshop
    const wpAnchor = container.querySelector('.wp-anchor') as HTMLButtonElement
    expect(wpAnchor).not.toBeNull()
    expect(wpAnchor.querySelector('.wp-anchor-label')).not.toBeNull()
    fireEvent.click(wpAnchor)
    const wpPopover = container.querySelector('.wp-popover')
    expect(wpPopover).not.toBeNull()
    const wpExpand = wpPopover?.querySelector('button[aria-label="全屏详情"]') as HTMLButtonElement
    expect(wpExpand).not.toBeNull()
    fireEvent.click(wpExpand)
    expect(container.querySelector('.wp-workshop')).not.toBeNull()
    fireEvent.click(container.querySelector('.wp-workshop-close')!)

    // 4. Capabilities button in .ask -> CapabilitiesPopover -> ⤢ CapabilitiesCenter
    const capBtn = container.querySelector('.ask .composer-cap-btn') as HTMLButtonElement
    expect(capBtn).not.toBeNull()
    fireEvent.click(capBtn)
    const capPopover = container.querySelector('.cap-popover')
    expect(capPopover).not.toBeNull()
    const capExpand = capPopover?.querySelector(
      'button[aria-label="全屏详情"]',
    ) as HTMLButtonElement
    expect(capExpand).not.toBeNull()
    fireEvent.click(capExpand)
    expect(container.querySelector('.cap-workshop')).not.toBeNull()
    fireEvent.click(container.querySelector('.cap-workshop-close')!)

    // 5. BrandMark -> BrandMenuPopover
    const brandBtn = container.querySelector('.thread-brand-btn') as HTMLButtonElement
    expect(brandBtn).not.toBeNull()
    fireEvent.click(brandBtn)
    expect(container.querySelector('.brand-menu-popover')).not.toBeNull()
  })

  it('cycles holographic fullscreen Stage, Alt+Space Scrim chat, and standard restore button', () => {
    const { container, api } = renderShell()

    // Switch to focus mode: Stage fills the viewport with collapsed FocusSidebar.
    act(() => {
      const desktop = api()
      const sessionId = desktop.session.id
      desktop.setMode('focus')
      desktop.dispatch({ type: 'running', running: true, sessionId })
      desktop.dispatch({ type: 'assistant', sessionId, id: 'msg-stage-1' })
      desktop.dispatch({
        type: 'tool',
        sessionId,
        tool: {
          id: 'tool-stage-1',
          name: 'shell::exec',
          description: '执行构建检查',
          args: 'pnpm test',
          status: 'running',
        },
      })
    })

    expect(container.querySelector('.stage')).not.toBeNull()
    expect(container.querySelector('.focus-chat.is-collapsed')).not.toBeNull()
    const stageDesc = container.querySelector('.stage-head-center .stage-description.is-running')
    expect(stageDesc?.textContent).toBe('执行构建检查')

    // Alt+Space matches and toggles the dark holographic scrim with centered ChatPage.
    const altSpace = new KeyboardEvent('keydown', { key: ' ', altKey: true, bubbles: true })
    expect(matchesEvent(altSpace, 'Alt+Space')).toBe(true)
    act(() => {
      window.dispatchEvent(altSpace)
    })
    expect(getHolographicUi().scrimOpen).toBe(true)
    const scrim = container.querySelector('.holographic-scrim')
    expect(scrim).not.toBeNull()
    expect(scrim?.querySelector('.chat-page.is-in-scrim')).not.toBeNull()
    expect(scrim?.querySelector('.reasoning-picker')).not.toBeNull()
    expect(scrim?.querySelector('.model-picker')).not.toBeNull()

    // Clicking blank scrim dismisses back to fullscreen stage.
    fireEvent.click(scrim!)
    expect(getHolographicUi().scrimOpen).toBe(false)
    expect(container.querySelector('.holographic-scrim')).toBeNull()

    // Toggle via helper and dismiss via close (×) button.
    act(() => {
      toggleScrimChat()
    })
    expect(container.querySelector('.holographic-scrim')).not.toBeNull()
    fireEvent.click(container.querySelector('.holographic-scrim-close')!)
    expect(getHolographicUi().scrimOpen).toBe(false)
    expect(container.querySelector('.holographic-scrim')).toBeNull()

    // Returning to standard mode shows restore-stage button without any top-center status text.
    act(() => {
      api().setMode('standard')
    })
    const restoreBtn = container.querySelector('.chat-restore-stage-btn')
    expect(restoreBtn).not.toBeNull()
    expect(restoreBtn?.textContent).toContain('恢复全屏界面')
    expect(container.querySelector('.run-status')).toBeNull()
    expect(container.querySelector('.stage-description')).toBeNull()
  })

  it('enforces NodeTree fullscreen-only layout and mounts NetdiskPanel inside Sync Orb sheet', () => {
    openNodeTree('demo', 'panel')
    expect(nodeTreeUi().layout).toBe('full')
    expect(nodeTreeUi().projectId).toBe('demo')
    closeNodeTree()

    const { container } = render(
      <DesktopProvider>
        <NodeTreeVitals
          projectId="demo"
          location="/tmp/demo"
          nodes={[]}
          checkoutId=""
          busy={false}
          available
          demo
          onSelectHead={() => {}}
          onSelectBranch={() => {}}
        />
      </DesktopProvider>,
    )

    const orb = container.querySelector('.nodetree-vitals-orb') as HTMLButtonElement
    expect(orb).not.toBeNull()
    fireEvent.click(orb)

    const sheet = container.querySelector('.nodetree-vitals-sheet')
    expect(sheet).not.toBeNull()

    const toggle = sheet?.querySelector('.nodetree-netdisk-toggle') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    fireEvent.click(toggle)

    expect(sheet?.querySelector('.nodetree-netdisk-body')).not.toBeNull()
    expect(sheet?.textContent).toContain('百度网盘')
  })

  it('opens ModelPickerDialog directly on the manage tab under React StrictMode', () => {
    const { container } = render(
      <StrictMode>
        <DesktopProvider>
          <App />
        </DesktopProvider>
      </StrictMode>,
    )

    const modelTrigger = container.querySelector('.model-picker-trigger') as HTMLButtonElement
    expect(modelTrigger).not.toBeNull()
    fireEvent.click(modelTrigger)

    const modelSettingsBtn = container.querySelector(
      '.model-picker-settings-btn',
    ) as HTMLButtonElement
    expect(modelSettingsBtn).not.toBeNull()
    fireEvent.click(modelSettingsBtn)

    expect(container.querySelector('#desk-dialog-title')?.textContent).toBe('模型与供应商')
    const tabs = Array.from(container.querySelectorAll('.model-dialog-tab'))
    const manageTab = tabs.find((tab) => tab.textContent?.trim() === '模型与供应商')
    expect(manageTab?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('.model-dialog-manage')).not.toBeNull()
  })

  it('closes palette/dialog on Escape before scrim or popovers and clears scrim on leaving focus mode', () => {
    const { container, api } = renderShell()

    // Enter focus mode and open scrim chat + CommandPalette + dialog checks.
    act(() => {
      api().setMode('focus')
    })
    act(() => {
      toggleScrimChat()
      api().dispatch({ type: 'palette', open: true })
    })
    expect(getHolographicUi().scrimOpen).toBe(true)
    expect(container.querySelector('.palette')).not.toBeNull()

    // First Esc closes CommandPalette, leaving scrimOpen true.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.palette')).toBeNull()
    expect(getHolographicUi().scrimOpen).toBe(true)

    // Open Model dialog on top of scrim; Esc closes dialog first, leaving scrimOpen true.
    act(() => {
      api().dispatch({ type: 'dialog', dialog: 'model' })
    })
    expect(container.querySelector('.model-modal')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.model-modal')).toBeNull()
    expect(getHolographicUi().scrimOpen).toBe(true)

    // Leaving focus mode automatically clears scrimOpen so standard mode Esc is never swallowed.
    act(() => {
      api().setMode('standard')
    })
    expect(getHolographicUi().scrimOpen).toBe(false)

    // Even when a popover is open underneath CommandPalette, Esc closes CommandPalette first.
    act(() => {
      openPopover('capabilities')
      openPluginSettings('waw.browser')
      api().dispatch({ type: 'palette', open: true })
    })
    expect(container.querySelector('.palette')).not.toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelector('.palette')).toBeNull()
    expect(getHolographicUi().activePopover).toBe('capabilities')
  })

  it('toggles CapabilitiesPopover closed on second mousedown+click of .composer-cap-btn', () => {
    const { container } = renderShell()
    const capBtn = container.querySelector('.composer-cap-btn') as HTMLButtonElement
    expect(capBtn).not.toBeNull()

    // First real pointer click sequence: mousedown -> click opens popover.
    fireEvent.mouseDown(capBtn)
    fireEvent.click(capBtn)
    expect(getHolographicUi().activePopover).toBe('capabilities')
    expect(container.querySelector('.cap-popover')).not.toBeNull()

    // Second real pointer click sequence on the same button must close it (not close+reopen).
    fireEvent.mouseDown(capBtn)
    fireEvent.click(capBtn)
    expect(getHolographicUi().activePopover).toBeNull()
    expect(container.querySelector('.cap-popover')).toBeNull()
  })

  it('creates and selects a new session when clicking a sessionless remote project in WorkspacePopover', () => {
    const { container, api } = renderShell()
    const remoteProj = makeProject({
      id: 'remote-empty',
      name: 'prod-worker-01',
      kind: 'remote',
      location: 'ssh://root@10.0.0.8/srv/app',
    })

    // Hydrate a remote project that has zero sessions of its own.
    act(() => {
      api().dispatch({
        type: 'hydrate',
        projects: [...api().state.projects, remoteProj],
        sessions: api().state.sessions,
        activeSessionId: api().state.activeSessionId,
      })
      openPopover('workspace')
    })

    const remotePill = Array.from(
      container.querySelectorAll<HTMLButtonElement>('.workspace-remote-pill'),
    ).find((btn) => btn.textContent?.includes('prod-worker-01'))
    expect(remotePill).toBeDefined()

    fireEvent.click(remotePill!)

    expect(getHolographicUi().activePopover).toBeNull()
    const active = api().state.sessions.find((s) => s.id === api().state.activeSessionId)
    expect(active?.projectId).toBe('remote-empty')
  })
})
