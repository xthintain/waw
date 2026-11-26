/**
 * SIGWINCH: the terminal changes size and the whole frame has to be re-derived
 * from the new geometry.
 *
 * This is the one scenario a fake stdout cannot express at all. `useTerminalSize`
 * reads the tty, `cli.tsx` is listening for the signal, and every row budget,
 * wrap decision and pane split is computed from that number — so a wrong reading
 * here is not a cosmetic bug, it is the explanation for every mis-drawn frame
 * afterwards. Resizing a real pty is the only way to prove the number the app
 * holds is the number the terminal has.
 *
 * The app reports its own view of the geometry in `/help` (`size <cols>×<rows>`),
 * which turns the assertion into a comparison rather than a guess: read the
 * screen back and check the app agrees with the size the pty was given.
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

/** The frame's top border row, located by its corner rather than its index. */
function borderRow(): string {
  return (
    s
      .snapshot()
      .split('\n')
      .find((r) => r.includes('╭')) ?? ''
  )
}

describe('a pty resize', () => {
  it('is reflected in the size the app reports, and redraws the frame', async () => {
    await s.submit('/help')
    await s.waitFor('size 110×34')

    const wide = borderRow()
    // The frame is drawn to the full width of the terminal it believes it has.
    expect(wide.length).toBe(110)
    expect(wide.endsWith('╮')).toBe(true)

    await s.resize(88, 30)
    // `/help` APPENDS to the transcript, and the stream anchors its NEWEST rows at
    // the bottom — so on a 30-row terminal the diagnostics header is the first
    // thing to scroll off, and it never comes back on its own. (Measured on the
    // build before this change too.) `↑` scrolls back through the transcript, and
    // the header is at the TOP of the help page, so one scroll finds it.
    await s.submit('/clear')
    await s.waitForGone('size 110×34')
    await s.submit('/help')
    for (let i = 0; i < 12 && !s.snapshot().includes('size 88×30'); i++) await s.key('up')
    await s.waitFor('size 88×30')

    const narrow = borderRow()
    expect(narrow.length).toBe(88)
    expect(narrow.endsWith('╮')).toBe(true)
  })

  it('keeps the composer on the last row of the new height', async () => {
    // Rows 0..29. The frame may not start at row 0 (the topbar owns it), but the
    // composer is pinned to the bottom whatever the height is — a layout that
    // still drew at row 33 on a 30-row terminal would put the prompt off-screen.
    const lines = s.snapshot().split('\n')
    expect(lines.length).toBe(30)
    const composer = lines[29] ?? ''
    expect(composer).toContain('❯')

    await s.resize(110, 34)
    await s.submit('/help')
    await s.waitFor('size 110×34')
    expect(borderRow().length).toBe(110)
  })
})
