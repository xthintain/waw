/**
 * The escape hatches: a webview reload and a shell restart, both from the
 * keyboard (and from the palette). They exist because the only other path to
 * either was a tool call or a settings page.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { getHolographicUi, resetHolographicUi } from '../agent/holographic-ui-store'
import { buildCommands, type CommandHost } from './registry'
import type { Mode, Session } from '../types'

function host(running = false, mode: Mode = 'standard'): CommandHost {
  return {
    mode,
    dialog: null,
    running,
    sidePaneOpen: false,
    session: {
      id: 's1',
      projectId: 'p1',
      title: 't',
      createdAt: 0,
      updatedAt: 0,
      pinned: false,
      archived: false,
      messages: [],
      bodyLoaded: true,
    } as unknown as Session,
    background: null,
    images: [],
    project: null,
    dispatch: () => undefined,
    abort: () => undefined,
    newSession: () => undefined,
  }
}

describe('application commands', () => {
  beforeEach(() => {
    resetHolographicUi()
  })

  it('reloads the webview on Ctrl+R', () => {
    const reload = buildCommands(host(), []).find((command) => command.id === 'app.reload')
    expect(reload).toMatchObject({ keys: 'Ctrl+R', enabled: true, group: '应用' })
  })

  it('restarts the shell on Ctrl+Shift+R, but only where a shell exists', () => {
    const restart = buildCommands(host(), []).find((command) => command.id === 'app.restart')
    expect(restart?.keys).toBe('Ctrl+Shift+R')
    // The node test environment has no Tauri runtime, like the browser preview.
    expect(restart?.enabled).toBe(false)
  })

  it('does not steal a key another command already uses', () => {
    const commands = buildCommands(host(), [])
    const keys = commands.filter((command) => command.keys).map((command) => command.keys)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('routes holographic and contextual commands to holographic-ui-store', () => {
    const standardCommands = buildCommands(host(false, 'standard'), [])
    const focusCommands = buildCommands(host(false, 'focus'), [])

    const toggleScrimStandard = standardCommands.find((c) => c.id === 'holographic.toggle-scrim')
    const toggleScrimFocus = focusCommands.find((c) => c.id === 'holographic.toggle-scrim')
    expect(toggleScrimStandard).toMatchObject({ keys: 'Alt+Space', enabled: false })
    expect(toggleScrimFocus).toMatchObject({ keys: 'Alt+Space', enabled: true })
    toggleScrimFocus?.run()
    expect(getHolographicUi().scrimOpen).toBe(true)

    const switcher = standardCommands.find((c) => c.id === 'workspace.switcher')
    expect(switcher).toMatchObject({ keys: 'Ctrl+P', enabled: true })
    switcher?.run()
    expect(getHolographicUi().activePopover).toBe('workspace')

    const toggleSidebarCmd = focusCommands.find((c) => c.id === 'view.toggle-sidebar')
    expect(toggleSidebarCmd).toMatchObject({ keys: 'Ctrl+B', enabled: true })
    toggleSidebarCmd?.run()
    expect(getHolographicUi().activePopover).toBeNull()

    const settingsCmd = standardCommands.find((c) => c.id === 'settings.open')
    expect(settingsCmd).toMatchObject({ keys: 'Ctrl+,', enabled: true })
    settingsCmd?.run()
    expect(getHolographicUi().activePopover).toBe('brand')

    const capabilitiesCmd = standardCommands.find((c) => c.id === 'capabilities.open')
    expect(capabilitiesCmd).toMatchObject({ keys: 'Ctrl+Shift+U', enabled: true })
    capabilitiesCmd?.run()
    expect(getHolographicUi().activeWorkshop).toBe('capabilities')
    expect(getHolographicUi().activePopover).toBeNull()

    const wallpaperCmd = standardCommands.find((c) => c.id === 'background.workshop')
    expect(wallpaperCmd).toMatchObject({ keys: null, enabled: true })
    wallpaperCmd?.run()
    expect(getHolographicUi().activeWorkshop).toBe('wallpaper')
  })
})
