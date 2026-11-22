/**
 * The escape hatches: a webview reload and a shell restart, both from the
 * keyboard (and from the palette). They exist because the only other path to
 * either was a tool call or a settings page.
 */
import { describe, expect, it } from 'vitest'
import { buildCommands, type CommandHost } from './registry'
import type { Session } from '../types'

function host(running = false): CommandHost {
  return {
    mode: 'standard',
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
})
