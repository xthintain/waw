/**
 * Annotated markdown → renderable lines.
 *
 * The load-bearing property is that the RENDERER and the ROW BUDGET read the
 * same `annotate()` output: a prefix that is drawn but not measured (or the
 * reverse) silently overflows the body band, which is the bug this file exists
 * to pin.
 */
import { describe, expect, it } from 'vitest'
import { annotate, clipLines, lineWidthText } from '../src/stream/annotate.js'
import { assertIconWidths, toolStyle } from '../src/stream/tool-icon.js'

const flat = (lines: ReturnType<typeof annotate>) => lines.map(lineWidthText)

/** The structure tests read the TIGHT output: leading is covered in its own block. */
const tight = (text: string, width?: number) => annotate(text, width, 1)

describe('annotate — structure becomes renderable lines', () => {
  it('keeps headings, with a level bar as a prefix', () => {
    const l = tight('# 标题\n## 小节\n### 细目')
    expect(l[0]!.prefix).toBe('┃ ')
    expect(l[0]!.segs[0]).toMatchObject({ text: '标题', tone: 'heading' })
    expect(l[1]!.prefix).toBe('│ ')
    expect(l[2]!.prefix).toBe('') // h3 relies on weight, not another marker
    expect(l[2]!.segs[0]!.tone).toBe('heading')
  })

  it('turns a divider into a real rule sized to the body width', () => {
    const wide = tight('---', 60)[0]!
    const narrow = tight('***', 20)[0]!
    expect(wide.segs[0]!.tone).toBe('rule')
    expect(wide.segs[0]!.text.length).toBe(60)
    expect(narrow.segs[0]!.text.length).toBe(20)
    // Never below a usable minimum, so a tiny terminal still shows a line.
    expect(tight('___', 4)[0]!.segs[0]!.text.length).toBe(8)
  })

  it('renders a GitHub callout as a framed card with rails', () => {
    const l = tight('> [!IMPORTANT]\n> 关键结论\n> 第二行')
    expect(l).toHaveLength(4) // top + 2 body + bottom
    expect(l[0]!.segs[0]!.text.startsWith('┏━ 重要')).toBe(true)
    expect(l[0]!.segs[0]!.tone).toBe('accent')
    expect(l[1]!.prefix).toBe('┃ ')
    expect(flat(l).slice(1, 3)).toEqual(['┃ 关键结论', '┃ 第二行'])
    expect(l[3]!.segs[0]!.text.startsWith('┗')).toBe(true)
  })

  it('tones each callout kind differently', () => {
    const tone = (kind: string) => tight(`> [!${kind}]\n> x`)[0]!.segs[0]!.tone
    expect(tone('IMPORTANT')).toBe('accent')
    expect(tone('WARNING')).toBe('warn')
    expect(tone('CAUTION')).toBe('danger')
    expect(tone('TIP')).toBe('ok')
    expect(tone('NOTE')).toBe('note')
  })

  it('aligns a run of `label: value` lines into a summary block', () => {
    const l = tight('根因：SSE 协议错配\n影响：2 个空回合')
    // One pad column past the longest label, so the values line up (both labels are 2 wide here).
    expect(l[0]!.prefix).toBe('根因 ')
    expect(l[1]!.prefix).toBe('影响 ')
    expect(l[0]!.prefixTone).toBe('dim')
    expect(l[0]!.segs[0]).toMatchObject({ text: 'SSE 协议错配', tone: 'value' })
  })

  it('marks inline emphasis and code as their own segments', () => {
    const [line] = tight('改 **llm.wireFormat** 即可，见 `endpoint.ts`')
    const tones = line!.segs.map((s) => s.tone)
    expect(tones).toContain('hl')
    expect(tones).toContain('code')
    // Nothing is lost: the flat text still says the same thing.
    expect(lineWidthText(line!)).toBe('改 llm.wireFormat 即可，见 endpoint.ts')
  })

  it('keeps list items as lines with a dim bullet', () => {
    const l = tight('- 第一项\n1. 第二步')
    expect(l[0]!.prefix).toBe('- ')
    expect(l[0]!.prefixTone).toBe('dim')
    expect(l[1]!.prefix).toBe('1. ')
  })

  it('measures the prefix as part of the line, so budgets cannot drift', () => {
    const l = tight('## 标题\n> [!TIP]\n> 建议')
    for (const line of l) {
      const total = lineWidthText(line)
      expect(total.startsWith(line.prefix)).toBe(true)
      expect(total.length).toBeGreaterThanOrEqual(line.prefix.length)
    }
    // The measured text is exactly what the renderer draws.
    expect(flat(l)[0]).toBe('│ 标题')
  })

  it('clips whole lines and tolerates both edges at once', () => {
    const l = tight('a\nb\nc\nd')
    expect(clipLines(l, 1, 1).map(lineWidthText)).toEqual(['b', 'c'])
    expect(clipLines(l, 99, 99)).toEqual([])
  })
})

describe('annotate — body leading (行距)', () => {
  const flat = (text: string, width: number | undefined, leading: 1 | 1.5 | 2) =>
    annotate(text, width, leading).map(lineWidthText)

  it('1 is a no-op: the source blank lines are the only gaps', () => {
    expect(flat('- 一\n- 二', undefined, 1)).toEqual(['- 一', '- 二'])
    expect(flat('- 一\n\n- 二', undefined, 1)).toEqual(['- 一', '', '- 二'])
  })

  it('1.5 puts one blank row after every logical line', () => {
    expect(flat('- 一\n- 二\n- 三', undefined, 1.5)).toEqual(['- 一', '', '- 二', '', '- 三'])
  })

  it('1.5 leaves wrapped rows tight (a terminal cannot place half a row)', () => {
    // 24 columns of text at width 10 wraps into 3 rendered rows, but they are ONE
    // logical line: airing them apart would fake a paragraph break mid-sentence.
    expect(flat('x'.repeat(24), 10, 1.5)).toEqual(['x'.repeat(24)])
  })

  it('2 airs every wrapped row, re-joining to exactly the original text', () => {
    const l = annotate('x'.repeat(24), 10, 2)
    const rows = l.filter((x) => lineWidthText(x).trim())
    expect(rows).toHaveLength(3)
    expect(rows.map(lineWidthText).join('')).toBe('x'.repeat(24))
    // …with a blank row between them and none trailing.
    expect(l.map(lineWidthText)).toEqual(['x'.repeat(10), '', 'x'.repeat(10), '', 'x'.repeat(4)])
  })

  it('2 does not leak text when the split crosses emphasis', () => {
    const l = annotate(`**${'a'.repeat(18)}**`, 12, 2)
    const rows = l.filter((x) => lineWidthText(x).trim())
    expect(rows.map(lineWidthText).join('')).toBe('a'.repeat(18))
    // The emphasis tone rides along into the continuation rows.
    expect(rows.every((r) => r.segs.every((s) => s.tone === 'hl'))).toBe(true)
  })

  it('2 degrades to logical leading when the width is unknown', () => {
    expect(flat('- 一\n- 二', undefined, 2)).toEqual(['- 一', '', '- 二'])
  })

  it('2 also degrades on a very narrow body instead of splitting into slivers', () => {
    expect(flat('x'.repeat(24), 8, 2)).toEqual(['x'.repeat(24)])
  })

  it('keeps a callout box intact — a gap would tear its rail apart', () => {
    const l = flat('> [!NOTE]\n> 一\n> 二', undefined, 1.5)
    expect(l).toHaveLength(4)
    expect(l[0]!.startsWith('┏━ 说明 ')).toBe(true)
    expect(l.slice(1, 3)).toEqual(['┃ 一', '┃ 二'])
    expect(l[3]!.startsWith('┗')).toBe(true)
    // No gap THROUGH the frame, even at the airiest leading.
    expect(annotate('> [!NOTE]\n> 一\n> 二', undefined, 2).map(lineWidthText)).toEqual(l)
  })

  it('re-derives gaps uniformly instead of stacking on the source blanks', () => {
    expect(flat('a\n\n\n\nb', undefined, 1.5)).toEqual(['a', '', 'b'])
  })
})

describe('tool icons mirror the web catalog', () => {
  it('gives every category a 1-column icon (the row budget assumes it)', () => {
    expect(assertIconWidths()).toEqual([])
  })

  it('maps names by category prefix, with aliases for legacy names', () => {
    // Icons are monospaced symbols now, not emoji: an emoji the font lacks is
    // drawn by a fallback face at a different weight and height, which is what
    // made rows hard to read. `glyphs.test.ts` pins their existence in the font.
    expect(toolStyle('shell::exec').icon).toBe('§')
    expect(toolStyle('fs::apply_patch').icon).toBe('◆')
    expect(toolStyle('bash').icon).toBe('§') // legacy alias
    expect(toolStyle('websearch').icon).toBe('→')
    expect(toolStyle('mcp-browser::open')).toEqual(toolStyle('unknown::thing'))
    // Unknown categories fall back rather than throwing.
    expect(toolStyle('').icon).toBe('·')
  })
})
