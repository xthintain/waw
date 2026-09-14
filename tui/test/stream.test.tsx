import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import { Stream, gradientColor, normalizeMarkdown } from '../src/stream/Stream.js'
import { normalizeAssistantMarkdown } from '../src/lib/normalize-markdown.js'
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

describe('normalizeMarkdown', () => {
  it('strips bold, italic, inline code, and strikethrough', () => {
    expect(normalizeMarkdown('**bold** and *em* and `code` and ~~gone~~')).toBe(
      'bold and em and code and gone',
    )
  })

  it('collapses heading markers, blockquotes, and list bullets', () => {
    expect(normalizeMarkdown('# Heading\n## Sub\n> quote\n- one\n- two\n3. three')).toBe(
      'Heading\nSub\nquote\none\ntwo\nthree',
    )
  })

  it('renders links and images as their text, and unwraps code fences', () => {
    expect(normalizeMarkdown('[docs](https://a.b) and ![alt](x.png)')).toBe('docs and alt')
    expect(normalizeMarkdown('```ts\nconst a = 1\n```\nrest')).toBe('const a = 1\nrest')
  })

  it('keeps plain prose and line breaks intact', () => {
    expect(normalizeMarkdown('plain text\nwith two lines')).toBe('plain text\nwith two lines')
  })

  it('normalizes an answer block and renders it as prose (no raw markers)', () => {
    const blocks: StreamBlock[] = [
      { kind: 'open', label: 'agent' },
      { kind: 'text', text: '## Summary\n**deploy** done' },
      { kind: 'close' },
    ]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} />)
    const f = stripAnsi(lastFrame())
    unmount()
    expect(f).toContain('Summary')
    expect(f).toContain('deploy done')
    expect(f).not.toContain('##')
    expect(f).not.toContain('**')
  })
})

describe('normalizeAssistantMarkdown (web-native copy)', () => {
  it('collapses 3+ newlines and trims the end', () => {
    expect(normalizeAssistantMarkdown('a\n\n\n\nb\n\n')).toBe('a\n\nb')
  })

  it('unescapes literal \\n and strips zero-width chars', () => {
    expect(normalizeAssistantMarkdown('line1\\nline2​')).toBe('line1\nline2')
  })

  it('promotes consecutive colon lines into a list', () => {
    expect(normalizeAssistantMarkdown('能力：甲\n能力：乙')).toBe('- **能力**：甲\n- **能力**：乙')
  })

  it('drops a single stray open backtick instead of eating the prose', () => {
    expect(normalizeAssistantMarkdown('用 `echo` 查看,\n再跑 `git status')).toBe(
      '用 `echo` 查看,\n再跑 git status',
    )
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
