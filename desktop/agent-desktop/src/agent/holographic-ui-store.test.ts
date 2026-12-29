import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closePopover,
  closeScrimChat,
  closeWorkshop,
  dismissTopOverlay,
  getHolographicUi,
  getHolographicUiVersion,
  openPluginSettings,
  openPopover,
  openScrimChat,
  openWorkshop,
  resetHolographicUi,
  setCapabilitiesTab,
  setFocusHudOpen,
  setStageAvailable,
  subscribeHolographicUi,
  toggleFocusHud,
  togglePopover,
  toggleScrimChat,
} from './holographic-ui-store'

describe('holographic-ui-store', () => {
  beforeEach(() => {
    resetHolographicUi()
  })

  it('starts clean and notifies subscribers only when state changes', () => {
    const listener = vi.fn()
    const unsubscribe = subscribeHolographicUi(listener)
    const initial = getHolographicUi()
    const v0 = getHolographicUiVersion()

    expect(initial).toEqual({
      scrimOpen: false,
      scrimAutoFrozen: false,
      stageAvailable: false,
      activePopover: null,
      activeWorkshop: null,
      capabilitiesTab: 'plugins',
      pluginSettingsId: null,
      focusHudOpen: false,
      workspaceLayout: 'popover',
    })

    // No-op writes keep snapshot identity and do not bump version.
    closePopover()
    expect(getHolographicUi()).toBe(initial)
    expect(getHolographicUiVersion()).toBe(v0)
    expect(listener).not.toHaveBeenCalled()

    openPopover('workspace')
    expect(getHolographicUi().activePopover).toBe('workspace')
    expect(getHolographicUiVersion()).toBe(v0 + 1)
    expect(listener).toHaveBeenCalledTimes(1)

    unsubscribe()
    closePopover()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('toggles contextual popovers cleanly and clears pluginSettingsId on close or switch', () => {
    togglePopover('workspace')
    expect(getHolographicUi().activePopover).toBe('workspace')

    togglePopover('capabilities')
    openPluginSettings('plugin-x')
    expect(getHolographicUi().activePopover).toBe('capabilities')
    expect(getHolographicUi().pluginSettingsId).toBe('plugin-x')

    // Toggling off capabilities clears pluginSettingsId.
    togglePopover('capabilities')
    expect(getHolographicUi().activePopover).toBeNull()
    expect(getHolographicUi().pluginSettingsId).toBeNull()

    // closePopover() also clears pluginSettingsId.
    openPopover('capabilities')
    openPluginSettings('plugin-y')
    closePopover()
    expect(getHolographicUi().activePopover).toBeNull()
    expect(getHolographicUi().pluginSettingsId).toBeNull()

    // Switching from capabilities to another popover clears pluginSettingsId.
    openPopover('capabilities')
    openPluginSettings('plugin-z')
    openPopover('brand')
    expect(getHolographicUi().activePopover).toBe('brand')
    expect(getHolographicUi().pluginSettingsId).toBeNull()

    closePopover()
    expect(getHolographicUi().activePopover).toBeNull()
  })

  it('closes active popover when opening a fullscreen workshop', () => {
    openPopover('capabilities')
    openWorkshop('capabilities', { capabilitiesTab: 'workflows' })

    expect(getHolographicUi().activePopover).toBeNull()
    expect(getHolographicUi().activeWorkshop).toBe('capabilities')
    expect(getHolographicUi().capabilitiesTab).toBe('workflows')

    setCapabilitiesTab('tools')
    expect(getHolographicUi().capabilitiesTab).toBe('tools')

    openPluginSettings('my-plugin')
    expect(getHolographicUi().pluginSettingsId).toBe('my-plugin')

    // Switching to another workshop clears inline plugin settings.
    openWorkshop('wallpaper')
    expect(getHolographicUi().activeWorkshop).toBe('wallpaper')
    expect(getHolographicUi().pluginSettingsId).toBeNull()

    closeWorkshop()
    expect(getHolographicUi().activeWorkshop).toBeNull()
  })

  it('manages scrimOpen and scrimAutoFrozen lifecycle', () => {
    openScrimChat(true)
    expect(getHolographicUi().scrimOpen).toBe(true)
    expect(getHolographicUi().scrimAutoFrozen).toBe(true)

    closeScrimChat()
    expect(getHolographicUi().scrimOpen).toBe(false)
    expect(getHolographicUi().scrimAutoFrozen).toBe(false)

    toggleScrimChat()
    expect(getHolographicUi().scrimOpen).toBe(true)
    expect(getHolographicUi().scrimAutoFrozen).toBe(false)

    openScrimChat(true)
    expect(getHolographicUi().scrimAutoFrozen).toBe(true)

    toggleScrimChat()
    expect(getHolographicUi().scrimOpen).toBe(false)
    expect(getHolographicUi().scrimAutoFrozen).toBe(false)
  })

  it('dismisses top overlay in strict precedence order', () => {
    openScrimChat(true)
    openPopover('capabilities')
    openWorkshop('capabilities')
    openPluginSettings('plugin-a')

    expect(dismissTopOverlay()).toBe(true)
    expect(getHolographicUi().pluginSettingsId).toBeNull()
    expect(getHolographicUi().activeWorkshop).toBe('capabilities')

    // Re-open popover underneath workshop to verify workshop precedes popover.
    openPopover('brand')
    expect(dismissTopOverlay()).toBe(true)
    expect(getHolographicUi().activeWorkshop).toBeNull()
    expect(getHolographicUi().activePopover).toBe('brand')

    expect(dismissTopOverlay()).toBe(true)
    expect(getHolographicUi().activePopover).toBeNull()
    expect(getHolographicUi().scrimOpen).toBe(true)

    expect(dismissTopOverlay()).toBe(true)
    expect(getHolographicUi().scrimOpen).toBe(false)
    expect(getHolographicUi().scrimAutoFrozen).toBe(false)

    expect(dismissTopOverlay()).toBe(false)
  })

  it('tracks stage availability and focus HUD drawer state', () => {
    setStageAvailable(true)
    expect(getHolographicUi().stageAvailable).toBe(true)

    toggleFocusHud()
    expect(getHolographicUi().focusHudOpen).toBe(true)

    setFocusHudOpen(false)
    expect(getHolographicUi().focusHudOpen).toBe(false)

    resetHolographicUi()
    expect(getHolographicUi().stageAvailable).toBe(false)
    expect(getHolographicUi().focusHudOpen).toBe(false)
  })
})
