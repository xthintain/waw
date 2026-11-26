/**
 * The input seam, driven by raw bytes: a chunk that carries text AND Enter, and
 * the editing keys that move inside the line.
 *
 * WHY THIS FILE EXISTS AT ALL. A terminal does not deliver one keypress per read.
 * Type fast, paste, or let a pty harness write without pacing itself, and the app
 * sees `"hello\r"` as a single chunk — and Ink, which splits ESCAPE sequences out
 * of a coalesced read but not a carriage return, hands it over as one key with
 * `return: false`. The Enter was lost and the CR was typed into the prompt as a
 * literal control character. That is invisible to an in-process test, because
 * `ink-testing-library` calls the input handler with the two keys already apart:
 * only bytes arriving from a real terminal reproduce it.
 *
 * EVERY CASE OPENS A FRESH CONVERSATION FIRST. The scripted endpoint
 * (`fake-llm.ts`) only runs its echo cycle while the message list has no tool
 * result in it, so turn 1 of a session emits `echo received <text>` and a
 * `misc::echo` call, while turn 2 onwards emits the bare `echo complete`.
 * Asserting on the echoed text therefore means asserting on turn 1 — which is
 * the honest thing to do anyway, since the text under test is the prompt.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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

/** Start from an empty conversation, so the next submit is turn 1 of a session. */
async function newConversation(): Promise<void> {
  await s.submit('/new')
  await s.waitFor('a terminal AI agent')
}

describe('a coalesced chunk carries its own Enter', () => {
  it('submits when the text and the CR arrive in ONE write', async () => {
    await newConversation()
    // Deliberately NOT `submit()`: that paces the text and the Enter into two
    // writes, which is exactly the case that already worked. One write is the
    // regression — before the fix the prompt sat in the composer with a stray CR
    // in it, and the model was never asked anything.
    s.write('coalesced submit\r')
    await s.waitFor('received coalesced submit')

    // The composer is empty again: the CR was consumed as Enter, not inserted.
    // Read the LAST row, not `rowHas('❯', …)` — the transcript echoes the prompt
    // under its own `❯`, so a needle search would match the user row instead.
    const lines = s.snapshot().split('\n')
    const composer = lines[lines.length - 1] ?? ''
    expect(composer).toContain('❯')
    expect(composer).not.toContain('coalesced')
  })

  it('still submits when only the CR arrives', async () => {
    await newConversation()
    await s.submit('separate writes')
    await s.waitFor('received separate writes')
  })
})

describe('editing inside the line', () => {
  it('backspace deletes the character before the caret', async () => {
    await newConversation()
    await s.type('hellp')
    await s.key('backspace')
    await s.key('enter')
    await s.waitFor('received hell')
    // The typo must be GONE, not merely followed by a correction.
    expect(s.snapshot()).not.toContain('hellp')
  })

  it('the left arrow moves the caret, so text lands mid-line', async () => {
    await newConversation()
    await s.type('ac')
    await s.key('left')
    await s.type('b')
    await s.key('enter')
    await s.waitFor('received abc')
  })
})
