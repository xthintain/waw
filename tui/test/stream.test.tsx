import { describe, expect, it } from 'vitest'
import { render } from 'ink-testing-library'
import {
  Stream,
  fitStream,
  blockLines,
  gradientColor,
  normalizeMarkdown,
  thinkCtxDefault,
} from '../src/stream/Stream.js'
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

describe('row budget is wrap-aware (CJK folds consume budget)', () => {
  /** Wrap arithmetic is measured TIGHT: leading is its own concern (see below). */
  const rows = (b: StreamBlock, columns?: number) => blockLines(b, columns, undefined, -1, 1)

  // Content width for body rows at an 80-col terminal: 80 − 2(pad) − 4(rail+indent) = 74.
  const cols = 80
  const wide = '汉'.repeat(40) // display width 80 > 74 → folds into 2 rows

  it('blockLines folds a CJK/long line into ceil(width / columns) rows', () => {
    expect(rows({ kind: 'text', text: wide }, cols)).toBe(2)
    expect(rows({ kind: 'text', text: 'x'.repeat(40) }, cols)).toBe(1)
    expect(rows({ kind: 'text', text: `a\n${wide}\nb` }, cols)).toBe(4)
    // No usable width (test/pipe) → legacy one-row-per-line.
    expect(rows({ kind: 'text', text: wide }, undefined)).toBe(1)
    // A stats-heavy close line is NOT wrap-counted: the turn rail draws with
    // `wrap="truncate"`, so it takes one row however long its label is. Charging
    // the folded count reserved a row the screen never got (measured against a
    // real frame), which left a blank strip under the last block.
    expect(
      rows(
        { kind: 'close', stats: { durationMs: 2100, llmMs: 1400, toolMs: 700, toolCount: 1 } },
        40,
      ),
    ).toBe(1)
  })

  it('fitStream keeps the suffix within budget when lines fold', () => {
    // 6 short lines (1 row each) + 6 folding lines (2 rows each) = 18 rows.
    const text = ['x', 'x', 'x', 'x', 'x', 'x', wide, wide, wide, wide, wide, wide].join('\n')
    const blocks: StreamBlock[] = [
      { kind: 'open', label: 'agent' },
      { kind: 'text', text },
      { kind: 'close' },
    ]
    // total = open(1) + [air 1 + text(6·1 + 6·2)] + [air 1 + close 1] = 22 rows;
    // budget 12 → the head (open + the text's air + 7 text lines) is clipped and
    // the newest rows stay anchored.
    const {
      blocks: visible,
      air,
      clipTop,
      clipBottom,
    } = fitStream(blocks, 12, 0, cols, undefined, 1)
    expect(visible).toHaveLength(2)
    expect(visible[0]).toMatchObject({ kind: 'text' })
    expect(visible[1]).toMatchObject({ kind: 'close' })
    expect(air).toEqual([1, 1])
    expect(clipTop).toBe(8)
    expect(clipBottom).toBe(0)
    // Exact kept-visual-rows arithmetic from the known per-line fold heights,
    // with the air row that now heads the text block:
    // kept text rows (heights[clipTop .. end)) + the close line (1 row).
    const heights = [1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2]
    const keptText = heights.slice(clipTop, heights.length - clipBottom).reduce((a, b) => a + b, 0)
    expect(keptText + 1).toBeLessThanOrEqual(12)
  })

  it('leading is charged by the budget, not just drawn by the renderer', () => {
    // Two logical lines, each folding to 2 visual rows at this width.
    const b: StreamBlock = { kind: 'text', text: `${wide}\n${wide}` }
    expect(blockLines(b, cols, undefined, -1, 1)).toBe(4)
    // 1.5 adds a gap row between logical lines only (wrapped rows stay tight).
    expect(blockLines(b, cols, undefined, -1, 1.5)).toBe(5)
    // 2 also airs the wrapped rows: (2 rows + 1 gap) × 2, plus the gap between.
    expect(blockLines(b, cols, undefined, -1, 2)).toBe(7)
    // Unknown width cannot split rows → 2 degrades to the logical policy.
    expect(blockLines(b, undefined, undefined, -1, 2)).toBe(3)
  })

  it('folded rows consume budget: a 2-logical-line CJK block needs 4 rows', () => {
    const blocks: StreamBlock[] = [{ kind: 'text', text: `${wide}\n${wide}` }]
    expect(rows(blocks[0]!, cols)).toBe(4)
    // Legacy per-line math would call this 2 rows and "fit" a 2-row budget;
    // wrap-aware math clips a whole logical line (2 visual rows) so the frame
    // stays inside the terminal.
    const r = fitStream(blocks, 2, 0, cols, undefined, 1)
    expect(r.clipTop).toBe(1)
    // Both lines fold to 2 rows: kept = 4 − 2·clipTop − 2·clipBottom = 2 ≤ 2.
    const kept = 4 - 2 * (r.clipTop + r.clipBottom)
    expect(kept).toBeLessThanOrEqual(2)
  })
})

describe('thinking segment (limit · follow · collapse · expand)', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `t${i}`)
  const segment = (n: number, ms?: number): StreamBlock => ({
    kind: 'thinking',
    text: lines(n).join('\n'),
    ms,
  })

  it('streaming: capped window following the tail, with a hidden-head marker', () => {
    const blocks = [segment(30), { kind: 'close' }]
    const ctx = { ...thinkCtxDefault, running: true, follow: true }
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running think={ctx} />)
    const f = stripAnsi(lastFrame() ?? '')
    unmount()
    expect(f).toContain('thinking')
    expect(f).toContain('tail')
    expect(f).toContain('⋮ 20 lines above')
    // Only the tail is drawn — the head is out of the window, not just scrolled.
    expect(f).toContain('t29')
    expect(f).not.toContain('t0\n')
  })

  it('settled: a single summary row with its measured span', () => {
    const blocks = [segment(30, 4200), { kind: 'close' }]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} />)
    const f = stripAnsi(lastFrame() ?? '')
    unmount()
    expect(f).toContain('thought · 4.2s')
    expect(f).toContain('chars')
    // The hint names the key AND the pointer. Only the segment `ctrl+e` would
    // actually act on says `ctrl+e`; a page with several used to print it on all
    // of them while the key always went to the newest.
    expect(f).toContain('ctrl+e or click')
    // Collapsed means ONE row: no body, no markers.
    expect(f).not.toContain('⋮')
    expect(f).not.toContain('t29')
  })

  it('expanded: window with a position readout and a page hint', () => {
    const blocks = [segment(30, 4200), { kind: 'close' }]
    const ctx = { ...thinkCtxDefault, focusIndex: 0, offset: 0 }
    const { lastFrame, unmount } = render(<Stream blocks={blocks} think={ctx} />)
    const f = stripAnsi(lastFrame() ?? '')
    unmount()
    expect(f).toContain('expanded')
    expect(f).toContain('lines 1–14 / 30')
    expect(f).toContain('⋮ 16 lines below · pgdn for more')
  })

  it('the row budget counts the WINDOW, never the whole reasoning text', () => {
    const b = segment(30)
    const ctx = { ...thinkCtxDefault, running: true, follow: true }
    // header + "⋮ 20 lines above" + 10 visible lines
    expect(blockLines(b, 80, ctx, 0)).toBe(12)
    // Settled and collapsed: one summary row.
    expect(blockLines(segment(30, 4200), 80, thinkCtxDefault, 0)).toBe(1)
    // Long un-windowed text without a ctx keeps the legacy full count.
    expect(blockLines(b, 80)).toBe(30)
  })

  it('mid-collapse the body shrinks to the animated line count', () => {
    const blocks = [segment(30, 4200), { kind: 'close' }]
    const ctx = {
      ...thinkCtxDefault,
      running: true,
      follow: true,
      anim: { index: 0, lines: 4, kind: 'collapse' as const },
    }
    // header + "⋮ 26 lines above" + the 4 animated lines
    expect(blockLines(blocks[0]!, 80, ctx, 0)).toBe(1 + 1 + 4)
  })
})

describe('Stream agent-turn frame (B+C: through-line label + rail)', () => {
  const open: StreamBlock = { kind: 'open', label: 'agent' }

  it('running: the rail frames the turn and the live working marker glows', () => {
    const blocks: StreamBlock[] = [
      open,
      { kind: 'text', text: 'hi' },
      { kind: 'close', label: 'working', live: true },
    ]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running phase={0} />)
    const f = lastFrame()
    unmount()
    const text = stripAnsi(f)
    // Through-line label + rail prefix on every frame line; no ambiguous-width ◈.
    expect(text).toContain('── agent ─')
    expect(text).toContain('┃')
    expect(text).toContain('working')
    expect(text).toContain('…')
    expect(text).not.toContain('◈')
  })

  it('done: the close settles with stats and the rail dims (no working marker)', () => {
    const blocks: StreamBlock[] = [
      open,
      { kind: 'text', text: 'hi' },
      { kind: 'close', stats: { durationMs: 2100, llmMs: 1400, toolMs: 700, toolCount: 1 } },
    ]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running={false} />)
    const f = lastFrame()
    unmount()
    const text = stripAnsi(f)
    expect(text).toContain('done')
    expect(text).toContain('2.1s')
    expect(text).toContain('llm 1.4s')
    expect(text).toContain('tools 700ms')
    expect(text).not.toContain('working')
  })

  it('body lines inside the frame are railed and indented; user lines are not', () => {
    const blocks: StreamBlock[] = [
      { kind: 'user', text: 'hello' },
      open,
      { kind: 'tool', name: 'shell::exec', status: 'done', durationMs: 320 },
      { kind: 'close' },
    ]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} running={false} />)
    const f = lastFrame()
    unmount()
    const text = stripAnsi(f)
    const lines = text.split('\n')
    const toolLine = lines.find((l) => l.includes('shell::exec'))!
    const userLine = lines.find((l) => l.includes('hello'))!
    // Tool sits inside the frame: railed + indented, with its measured duration.
    expect(toolLine).toContain('┃')
    expect(toolLine).toContain('done · 320ms')
    // The user prompt stays outside the frame.
    expect(userLine).not.toContain('┃')
  })
})

describe('a wrapped body line flows as TEXT, not as chopped flex items', () => {
  // Sibling <Text>s inside a <Box> are flex items. Once their combined width
  // passes the row, Yoga shrinks each one and Ink paints it at its shrunken
  // width: a paragraph came out as `.clau .cod .curs .carg …`, with the words
  // chopped AND spread across the line. Nesting the segments inside ONE <Text>
  // makes the whole run flow as text (verified against a real 100-col frame).
  const SEGMENTED =
    '目录：约 48 个子目录，绝大多数是工具/配置缓存（`.claude`、`.codex`、`.cursor`、`.cargo`、`~/.rustup`、`.m2`、`.gradle`、`.docker`、`.kube`、`.ssh` 等），Desktop、OneDrive、WorkBuddy、go、vimfiles、WPS。'

  const bodyRows = (columns: number) => {
    const blocks: StreamBlock[] = [{ kind: 'text', text: SEGMENTED }]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} columns={columns} />)
    const rows = stripAnsi(lastFrame() ?? '')
      .split('\n')
      .map((r) => r.replace(/^[\s┃│]*/, '').replace(/\s+$/, ''))
    unmount()
    return rows
  }

  it('keeps every inline-code name whole', () => {
    const flat = bodyRows(100).join('')
    for (const token of [
      '.claude',
      '.codex',
      '.cursor',
      '.cargo',
      '~/.rustup',
      '.gradle',
      '.docker',
      '.kube',
      '.ssh',
      'WorkBuddy',
    ]) {
      expect(flat).toContain(token)
    }
  })

  it('never opens a gap in the middle of the sentence', () => {
    const rows = bodyRows(100)
    // It really did wrap — the point is a multi-row paragraph…
    expect(rows.length).toBeGreaterThan(1)
    // …and the wrap re-joins to continuous prose: no double space, and nothing
    // dropped. (The rendered text drops the `` markers, hence the expected
    // length: the run is whole, not chopped.)
    const flat = rows.join('')
    expect(flat).not.toMatch(/\S {2,}\S/)
    expect(flat).toHaveLength(SEGMENTED.replace(/`/g, '').length)
  })
})

describe('the leading gap is a real row on screen', () => {
  // The budget reserves a row per leading gap, so the renderer must OCCUPY it:
  // an empty `<Text>{''}</Text>` measures zero height and collapses the row,
  // shifting everything below it up by one.
  const rowsOf = () => {
    const blocks: StreamBlock[] = [{ kind: 'text', text: '一\n二' }]
    const { lastFrame, unmount } = render(<Stream blocks={blocks} columns={80} />)
    const rows = stripAnsi(lastFrame() ?? '').split('\n')
    unmount()
    while (rows.length && !rows[rows.length - 1]!.trim()) rows.pop()
    return rows
  }

  it('draws one blank row between two logical lines at the default leading', () => {
    const rows = rowsOf()
    const content = rows.filter((r) => r.trim())
    expect(content).toHaveLength(2)
    // Exactly one row between them, and it is blank.
    expect(rows).toHaveLength(3)
    expect(rows[1]!.trim()).toBe('')
  })
})
