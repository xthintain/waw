/**
 * Tool calling, end to end in a PTY: the scripted model asks for `misc::echo`,
 * the kernel runs it, and the ROW the user reads — name, status, arguments,
 * result — is asserted off the screen.
 *
 * This is the part of the app an in-process test cannot vouch for. Tool output
 * is the tallest, most variable thing the transcript draws: it is measured
 * against a row budget, capped with a `⋯ N more` affordance, and re-flowed on
 * every frame. Whether the row a user sees actually contains the tool's name and
 * its result is a property of the painted screen, so that is where it is checked.
 *
 * The scripted endpoint (`fake-llm.ts`, a local SSE server the child is pointed
 * at through its config) is what makes this deterministic: it emits exactly one
 * `misc::echo` call carrying the user's text, so the arguments and the result
 * are both predictable from the prompt.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { glyph } from '../../src/theme.js'
import { PtySession } from './session.js'
import { startEchoModel, type EchoModel } from './fake-llm.js'

let s: PtySession
let model: EchoModel

beforeAll(async () => {
  model = await startEchoModel()
  s = new PtySession({ cols: 110, rows: 34, config: model.config })
  await s.start()
}, 40_000)

afterAll(async () => {
  await s.dispose()
  await model.close()
})

describe('a tool call rendered in the transcript', () => {
  beforeAll(async () => {
    await s.submit('probe the tool row')
    await s.waitFor('echo complete')
  }, 30_000)

  it('names the tool and marks it finished', () => {
    // The row is `🔧 misc::echo ✓ done · 0ms`. Asserted on ASCII only: the emoji
    // and `✓` are the row's chrome, and the name is what a user reads to know
    // which tool ran.
    expect(s.screen.text()).toContain('misc::echo')
    expect(s.screen.rowHas('misc::echo', 'done')).toBe(true)
  })

  it('shows the arguments the model sent and the result the tool returned', () => {
    const screen = s.screen.text()
    // The scripted model passes the user's text straight through as the argument…
    expect(screen).toContain('probe the tool row')
    // …and the echo tool returns it unchanged, drawn under the output marker.
    // `glyph.toolOut` is `│` (theme.ts): `⎿` was dropped when the glyph set was
    // cut down to symbols the terminal font really has, and this assertion kept
    // looking for the old one — passing on a build that was already gone.
    expect(s.screen.rowHas('probe the tool row', glyph.toolOut)).toBe(true)
  })

  it('closes the turn with a footer that accounts for the tool time', () => {
    // `──── done · 15ms · llm 15ms · tools 0ms ──`: a turn that ran a tool but
    // reports no tool time means the metrics seam is broken, not that the tool
    // was instant.
    //
    // Anchored on `llm`, not `done`: the topbar carries its own `✓ done` status
    // chip, and `rowHas` matches the FIRST row holding the needle — so a `done`
    // anchor would pass on the status bar and never look at the footer at all.
    expect(s.screen.rowHas('llm', 'done', 'tools')).toBe(true)
  })
})

describe('ctrl+o — the tool-output toggle', () => {
  it('expands the last tool row, then caps it again', async () => {
    // The expanded state is what draws the `ctrl+o collapse` affordance; before
    // the toggle the row shows neither it nor the `⋯ N more · ctrl+o expand`
    // hint, because this result is short enough to fit the cap.
    expect(s.screen.text()).not.toContain('ctrl+o collapse')

    await s.ctrl('o')
    await s.waitFor('ctrl+o collapse')
    expect(s.screen.text()).toContain('ctrl+o collapse')

    // The toggle is on the LAST tool row only, so pressing again must take the
    // hint away — a stuck-open row would leave a full dump in the transcript.
    // Polled, not settled: the hint has to be watched until it GOES, or a repaint
    // that has not happened yet reads as already-gone and passes for the wrong
    // reason (and fails for no reason under load).
    await s.ctrl('o')
    await s.waitForGone('ctrl+o collapse')
  })
})
