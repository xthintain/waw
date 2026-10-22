/**
 * A tool row shows WHAT ran and WHAT came back.
 *
 * The row used to render only its header — name, status, duration — while the
 * `note` (the command) and `output` fields sat populated and undrawn, so the
 * reader could see that `shell::exec` succeeded but never what it did. This is
 * the contract for the two lines that restore it, plus the right-alignment rule
 * that keeps them on the turn frame's rail.
 *
 * The line builder is pure and separate from the JSX for one reason: the row
 * budget (`rowSample`/`blockLines`) has to charge the same rows the renderer
 * draws. A block that draws three lines and declares one overflows the body band.
 */
import { describe, expect, it } from 'vitest'
import { toolCommandSegs, toolOutputLines, TOOL_OUTPUT_LINES } from '../src/stream/tool-row.js'

describe('toolCommandSegs — a command reads as verb, flags, arguments', () => {
  it('tones the command name, its flags and its quoted argument', () => {
    const segs = toolCommandSegs('pwsh -NoProfile -Command "Get-ChildItem tui/src"')
    const tones = (t: string) => segs.filter((s) => s.tone === t).map((s) => s.text)
    expect(tones('name')[0]).toBe('pwsh')
    expect(tones('flag')).toContain('-NoProfile')
    expect(tones('flag')).toContain('-Command')
    expect(tones('str')[0]).toBe('"Get-ChildItem tui/src"')
  })

  it('rejoins to exactly the input command', () => {
    for (const c of [
      'pwsh -NoProfile -Command "x y"',
      'git status',
      'npm run build -- --watch',
      '',
    ]) {
      expect(
        toolCommandSegs(c)
          .map((s) => s.text)
          .join(''),
      ).toBe(c)
    }
  })

  it('tones a long flag and its inline value', () => {
    const segs = toolCommandSegs('node --max-old-space-size=4096 build.js')
    expect(segs.some((s) => s.tone === 'flag' && s.text === '--max-old-space-size=4096')).toBe(true)
  })

  it('leaves an unquoted path argument as a name, not a string', () => {
    const segs = toolCommandSegs('node build.js')
    expect(segs.filter((s) => s.tone === 'name').map((s) => s.text)).toEqual(['node', 'build.js'])
  })
})

describe('toolOutputLines — long output is bounded, and says so', () => {
  const out = (n: number) => Array.from({ length: n }, (_, i) => `line-${i}`).join('\n')

  it('shows every line when the output is short', () => {
    const r = toolOutputLines(out(3))
    expect(r.lines).toEqual(['line-0', 'line-1', 'line-2'])
    expect(r.hidden).toBe(0)
  })

  it('caps a long output and reports what it held back', () => {
    const r = toolOutputLines(out(50))
    expect(r.lines).toHaveLength(TOOL_OUTPUT_LINES)
    expect(r.lines[0]).toBe('line-0')
    expect(r.hidden).toBe(50 - TOOL_OUTPUT_LINES)
  })

  it('does not claim hidden lines when the output fits exactly', () => {
    const r = toolOutputLines(out(TOOL_OUTPUT_LINES))
    expect(r.hidden).toBe(0)
  })

  it('drops trailing blank lines rather than spending a row on them', () => {
    const r = toolOutputLines('a\nb\n\n\n')
    expect(r.lines).toEqual(['a', 'b'])
    expect(r.hidden).toBe(0)
  })

  it('reports no lines for empty output', () => {
    expect(toolOutputLines('').lines).toEqual([])
    expect(toolOutputLines(undefined).lines).toEqual([])
  })

  it('counts the hidden lines after dropping trailing blanks', () => {
    const body = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n')
    const r = toolOutputLines(`${body}\n\n`)
    expect(r.hidden).toBe(20 - TOOL_OUTPUT_LINES)
  })
})
