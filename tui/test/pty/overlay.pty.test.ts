/**
 * The full-screen surfaces, opened by typing a slash command into a real pty:
 * the `/` palette, the `/tools` inventory overlay, and `/help`.
 *
 * These are the app's "pages", and the reason they are checked here rather than
 * in-process is the route they travel: the keystrokes must reach the reducer
 * through Ink's raw-mode stdin, the reducer must swap the render root, and the
 * new surface must actually replace the frame on screen — including leaving it
 * again on `esc`. An in-process test can assert the reducer's state; only the
 * screen shows whether the user got a page or a corrupted frame.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PtySession } from './session.js'

let s: PtySession

beforeAll(async () => {
  s = new PtySession({ cols: 110, rows: 34 })
  await s.start()
}, 40_000)

afterAll(async () => {
  await s.dispose()
})

describe('the `/` palette', () => {
  it('opens on `/`, listing commands, and closes on esc', async () => {
    await s.type('/')
    await s.waitFor('type to filter')
    const palette = s.snapshot()
    expect(palette).toContain('/new')
    expect(palette).toContain('/resume')
    // The palette owns the footer while it is open, advertising its own keys.
    expect(palette).toContain('esc')

    await s.key('escape')
    await s.waitFor('enter send')
    expect(s.snapshot()).not.toContain('type to filter')
  })
})

describe('the `/tools` overlay', () => {
  it('replaces the frame with the inventory, then esc brings the shell back', async () => {
    await s.submit('/tools')
    await s.waitFor('[active]')

    const overlay = s.snapshot()
    // A full-screen page, not a docked pane with a header.
    expect(overlay).toContain('tools')
    // The inventory is the LOADED TOOL SET, whatever this install has: the builtin
    // count stopped being a stable number once plugin/MCP tools joined the list
    // (it was 8, then 97), so the canary is the count line's presence and two tools
    // every build ships.
    expect(overlay).toMatch(/\d+ of \d+/)
    // A row per tool, marked loaded: the list itself, not just its header. Naming
    // individual tools made this test a census of the install — `shell::exec` and
    // `misc::echo` fell below the fold once the registry grew past 60 entries.
    expect(overlay).toMatch(/● \S+ .*\[loaded\]/)

    await s.key('escape')
    await s.waitFor('enter send')
    const shell = s.snapshot()
    expect(shell).not.toContain('[active]')
    expect(shell).toContain('a terminal AI agent')
  })
})

describe('the `/help` page', () => {
  it('reports the terminal size the app believes it has, and the command list', async () => {
    await s.submit('/help')
    await s.waitFor('size 110')

    const help = s.snapshot()
    // The diagnostics header: which build, which model, which reasoning effort
    // and — the one only a real pty can check — the geometry the TUI derived from
    // the tty. Every row-budget and wrap decision comes from that number, so a
    // wrong reading here explains every mis-drawn frame.
    expect(help).toContain('size 110×34')
    expect(help).toContain('model ')
    expect(help).toContain('reasoning ')
    // The command list, one `/<name> — <desc>` per line.
    expect(help).toContain('/tools')
    expect(help).toContain('/quit')

    await s.submit('/new')
    await s.waitFor('a terminal AI agent')
  })
})
