/**
 * The conversation page, driven in a real PTY: boot → type → Enter → read the
 * answer off the screen.
 *
 * This is the end-to-end path the in-process tests cannot reach. `submit` writes
 * text and Enter as two separate reads, the way a terminal delivers a person's
 * keystrokes, and the assertion is made against the settled SCREEN — so it covers
 * Ink's raw-mode stdin, the keypress parser, the reducer, the layout budget and
 * the ANSI the app writes, all at once.
 *
 * One session is shared by the tests in this file, in order: the app is a state
 * machine, and `/new` at the end is only meaningful because a conversation came
 * before it. Booting a fresh process per test would triple the runtime for no
 * extra coverage.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PtySession } from './session.js'
import { startEchoModel, type EchoModel } from './fake-llm.js'

let s: PtySession
let model: EchoModel

beforeAll(async () => {
  // A keyless kernel now refuses to run (it used to answer from a demo stub), so
  // the child is pointed at a local scripted endpoint instead of the network.
  model = await startEchoModel()
  s = new PtySession({ cols: 110, rows: 34, config: model.config })
  await s.start()
}, 40_000)

afterAll(async () => {
  await s.dispose()
  await model.close()
})

describe('the shell on a cold boot', () => {
  it('paints the composer, the footer and the welcome card', () => {
    const screen = s.snapshot()
    // Composer prompt, and the footer's key hints.
    expect(screen).toContain('❯')
    expect(screen).toContain('enter send')
    // The welcome card is not the tool inventory — a slash command that docked a
    // pane once left every later launch opening on a tool list.
    expect(screen).toContain('a terminal AI agent')
    expect(screen).not.toContain('shell::exec')
  })

  it("writes cli.tsx's terminal setup itself: cursor hidden, mouse reporting on", () => {
    // The grid cannot see mode sequences (the VT emulator drops them), so this is
    // the one assertion made against the raw bytes. Both are bootstrap calls in
    // `cli.tsx` that no in-process test executes.
    expect(s.raw).toContain('\x1b[?25l')
    expect(s.raw).toContain('\x1b[?1000h')
    expect(s.raw).toContain('\x1b[?1006h')
  })
})

describe('a submitted prompt', () => {
  it('shows the user row and the agent answer, and returns to idle', async () => {
    await s.submit('hi there')
    await s.waitFor('echo complete')
    const screen = s.snapshot()

    // The user's own words, echoed back as a row.
    expect(screen).toContain('hi there')
    // The agent turn: a header, the thinking row (the fake model streams
    // `reasoning_content`, which is what fills it), and the reply.
    expect(screen).toContain('agent')
    expect(screen).toContain('thought')
    expect(screen).toContain('echo received')
    // The turn closed, and the footer is no longer mid-run.
    expect(screen).toContain('done')
  })

  it('leaves the composer empty again', async () => {
    // A submit that cleared nothing would silently double-send the next prompt.
    // The row is `<prompt> <blinking caret>`, so the caret glyph is expected and
    // only the prompt text must be gone.
    await s.settle()
    const composer = s.snapshot().split('\n').at(-1) ?? ''
    expect(composer).toContain('❯')
    expect(composer).not.toContain('hi there')
  })
})

describe('/new', () => {
  it('starts a fresh session, clearing the finished conversation', async () => {
    await s.submit('/new')
    await s.waitFor('a terminal AI agent')
    expect(s.snapshot()).not.toContain('echo complete')
  })
})
