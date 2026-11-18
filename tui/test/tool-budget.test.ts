/**
 * The row budget must charge exactly the rows the renderer draws.
 *
 * `annotate()`/`blockLines` are the frame's single sizing authority: `fitStream`
 * hands the body a fixed band and every block declares its height. A block that
 * DRAWS more rows than it declared does not shrink — it pushes the stream past
 * the band and covers the pinned input row, which is the failure this file pins.
 *
 * The tool row is the case that broke: it draws header + command + N output
 * lines, and its sample was one `\n`-joined string. Measuring that string as a
 * single logical line charged ONE row for a five-row block.
 */
import { describe, expect, it } from 'vitest'
import { blockLines } from '../src/stream/Stream.js'
import { toolOutputLines } from '../src/stream/tool-row.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const toolRow = (over: Partial<Extract<StreamBlock, { kind: 'tool' }>> = {}): StreamBlock => ({
  kind: 'tool',
  name: 'shell::exec',
  status: 'done',
  durationMs: 1400,
  note: 'pwsh -NoProfile -Command "Get-ChildItem tui/src"',
  output: 'a\nb\nc',
  ...over,
})

const COLS = 100

describe('blockLines — a tool row declares what it draws', () => {
  it('charges header + command + one row per output line', () => {
    // 1 header, 1 command, 3 output lines — all short, so no wrapping.
    expect(blockLines(toolRow(), COLS)).toBe(5)
  })

  it('charges only the header when there is no note or output', () => {
    expect(blockLines(toolRow({ note: undefined, output: undefined }), COLS)).toBe(1)
  })

  it('charges the command without output', () => {
    expect(blockLines(toolRow({ output: undefined }), COLS)).toBe(2)
  })

  it('charges the collapse hint row when output is held back', () => {
    const many = Array.from({ length: 50 }, (_, i) => `l${i}`).join('\n')
    const { lines, hidden } = toolOutputLines(many)
    expect(hidden).toBeGreaterThan(0)
    // header + command + visible output + the "⋯ N more" row
    expect(blockLines(toolRow({ output: many }), COLS)).toBe(1 + 1 + lines.length + 1)
  })

  it('charges every output line once expanded, and no collapse hint', () => {
    const many = Array.from({ length: 10 }, (_, i) => `l${i}`).join('\n')
    // header + command + 10 output + the "ctrl+o collapse" row
    expect(blockLines(toolRow({ output: many, expanded: true }), COLS)).toBe(1 + 1 + 10 + 1)
  })

  it('charges ONE row for a long line — the card truncates instead of wrapping', () => {
    const wide = 'x'.repeat(200)
    // This used to assert the opposite (>2). The card DRAWS with `wrap="truncate"`,
    // so a 200-column output line is still one row on screen; charging the folded
    // count reserved rows that were never painted, which showed up as a blank
    // strip under the last block (measured in a real PTY frame) and threw off
    // click targeting by the same rows.
    expect(blockLines(toolRow({ note: undefined, output: wide }), COLS)).toBe(2)
    // A long COMMAND line is truncated the same way.
    expect(blockLines(toolRow({ note: 'y'.repeat(200), output: undefined }), COLS)).toBe(2)
  })
})
