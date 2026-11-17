/**
 * A failure has to be VISIBLE, not merely recorded in the state.
 *
 * The tool rows were already honest (status `err`, the message drawn under the
 * row, and the REASON kept rather than the preamble). These are the places where a
 * failure was recorded correctly and then drawn as something that reads like
 * ordinary output — which, to a user, is the same as not being told at all:
 *
 *   · a plugin that failed to load printed a dim, toneless line, phrased exactly
 *     like the `/resume` hints;
 *   · a FAILED turn's divider was drawn in the accent colour, identical to `done`;
 *   · `/tools` showed `[error]` on a broken server and never said why.
 *
 * Colour is asserted through the DECISION functions, not through a rendered frame:
 * chalk disables colour when stdout is not a TTY, so no test renderer in this
 * suite emits SGR at all — a hex assertion against a frame would pass for every
 * colour. The frame assertions therefore check the text (marker, label, reason),
 * and `metaLine` / `closeTone` pin the tone.
 */
import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Stream, closeTone, metaLine, thinkCtxDefault } from '../src/stream/Stream.js'
import { buildToolInventory } from '../src/input/toolIndex.js'
import type { ServerRow } from '../src/plugin/model.js'
import type { StreamBlock } from '../src/ui-state/model.js'

/** The rendered TEXT of a set of blocks. */
function drawText(blocks: StreamBlock[]): string {
  const { lastFrame, unmount } = render(
    <Stream blocks={blocks} running={false} think={thinkCtxDefault} />,
  )
  const frame = lastFrame() ?? ''
  unmount()
  return frame
}

describe('a failed plugin load reads as a failure', () => {
  it('carries a marker that survives having no colour at all', () => {
    // Piped output, a colour-blind reader, a stripped frame: the diagnosis has to
    // arrive anyway.
    const line = metaLine({
      kind: 'meta',
      err: true,
      text: 'plugin broken.plugin.mjs failed: missing dependency',
    })
    expect(line).toBe('✗ plugin broken.plugin.mjs failed: missing dependency')
    expect(drawText([{ kind: 'meta', err: true, text: 'plugin x failed: boom' }])).toContain(
      '✗ plugin x failed: boom',
    )
  })

  it('leaves an ordinary hint as a hint', () => {
    // `/resume` tips and error reports used to be the same grey line. (The bare
    // `/resume` tip is gone — it opens a picker now — so this pins the rule on
    // the message that remains.)
    const hint = 'no session "nope" — /resume lists them'
    expect(metaLine({ kind: 'meta', text: hint })).toBe(hint)
  })
})

describe('a failed turn does not end like a successful one', () => {
  it('tones the closing rail as an error', () => {
    expect(closeTone('failed')).toBe('err')
    expect(closeTone('done')).toBe('accent')
    expect(closeTone('interrupted')).toBe('accent')
  })

  it('still says the word, so the message survives without colour', () => {
    const frame = drawText([
      { kind: 'text', text: 'partial answer' },
      { kind: 'close', label: 'failed' },
    ])
    expect(frame).toContain('failed')
    expect(frame).toContain('partial answer')
  })
})

describe('/tools says why a server is broken', () => {
  const srv = (over: Partial<ServerRow> = {}): ServerRow => ({
    id: 'weather',
    name: 'weather',
    transport: 'stdio',
    state: 'idle',
    toolCount: 0,
    pids: [],
    enabled: true,
    origin: 'local',
    ...over,
  })

  it('carries the reason into the row description', () => {
    const items = buildToolInventory({
      tools: [],
      servers: [srv({ state: 'error', error: 'spawn ENOENT' })],
    })
    expect(items[0]!.desc).toContain('spawn ENOENT')
    expect(items[0]!.state).toBe('error')
  })

  it('does not invent a reason for a healthy server', () => {
    const items = buildToolInventory({
      tools: [],
      servers: [srv({ state: 'active', toolCount: 2 })],
    })
    expect(items[0]!.desc).not.toMatch(/error/i)
  })
})
