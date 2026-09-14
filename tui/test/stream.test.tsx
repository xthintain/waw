import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Stream, gradientColor } from '../src/stream/Stream.js'
import type { StreamBlock } from '../src/ui-state/model.js'

/** Strip ANSI CSI sequences so the asserted text is contiguous. */
function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
}

describe('gradientColor', () => {
  it('spans the ramp across a word and rolls with the phase', () => {
    // Valid hex ramp color.
    expect(gradientColor(0, 5, 0)).toMatch(/^#[0-9a-f]{6}$/)
    // Heads vs tails land on different stops (accent side vs think side).
    expect(gradientColor(0, 5, 0)).not.toBe(gradientColor(4, 5, 0))
    // Advancing the phase shifts the color at the same position (the roll).
    expect(gradientColor(0, 5, 0)).not.toBe(gradientColor(0, 5, 1))
  })

  it('a single char resolves to a stable ramp color', () => {
    const c = gradientColor(0, 1, 0)
    expect(c).toMatch(/^#[0-9a-f]{6}$/)
    // Same phase → same color; rolling changes it.
    expect(gradientColor(0, 1, 0)).toBe(c)
    expect(gradientColor(0, 1, 1)).not.toBe(c)
  })

  it('adjacent letters are tinted differently (the ramp, not a flat color)', () => {
    // In a five-letter word the head and tail are the two ends of the ramp.
    const colors = [0, 1, 2, 3, 4].map((i) => gradientColor(i, 5, 0))
    expect(new Set(colors).size).toBeGreaterThanOrEqual(3)
  })
})

describe('Stream agent-turn frame', () => {
  const open: StreamBlock = { kind: 'open', label: 'agent' }

  it('running: shows the open corner and the live ╰─◈─ working bottom marker', () => {
    const blocks: StreamBlock[] = [
      open,
      { kind: 'text', text: 'hi' },
      { kind: 'close', label: 'working', live: true },
    ]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running phase={0} />)
    const f = lastFrame()
    unmount()
    const text = stripAnsi(f)
    expect(text).toContain('╭─◈─')
    expect(text).toContain('agent')
    expect(text).toContain('╰─◈─')
    expect(text).toContain('working')
  })

  it('done: the frame closes symmetrically on ╰─◈─ done (no working marker)', () => {
    const blocks: StreamBlock[] = [open, { kind: 'text', text: 'hi' }, { kind: 'close' }]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running={false} />)
    const f = lastFrame()
    unmount()
    const text = stripAnsi(f)
    expect(text).toContain('╰─◈─ done')
    expect(text).not.toContain('working')
  })
})
