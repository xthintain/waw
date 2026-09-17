/**
 * What a shell command's output looks like by the time anyone reads it.
 *
 * A failing pwsh command does NOT hand back a readable error. Redirected stderr
 * arrives as PowerShell's serialized form — a `#< CLIXML` document whose element
 * text has ANSI escapes and newlines escaped as literal `_x001B_` / `_x000D_` /
 * `_x000A_`:
 *
 *   #< CLIXML<Objs Version="1.1.0.1" …><S S="Error">_x001B_[31;1mGet-ChildItem:
 *   _x001B_[0m_x000D__x000A_</S><S S="Error">…找不到路径"D:\nope"，因为该路径不存在。…
 *
 * The message IS in there, on one enormous line, wearing escape codes — so a user
 * who runs a failing command sees `_x001B_[31;1m` and concludes there is no error
 * information at all, and the model reads the same noise. Both consumers want the
 * same thing: the sentences PowerShell actually wrote.
 *
 * This module is the one place that turns the wire form into text. It runs on the
 * OUTPUT of a command, before anything else sees it.
 */
import { describe, expect, it } from 'vitest'
import { capHeadTail, decodeShellOutput } from '../src/agent/shell-output.js'

/** A real capture: `Get-ChildItem /definitely/not/here/xyz` on pwsh 7, stderr. */
const REAL_CLIXML_STDERR =
  '#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' +
  '<S S="Error">_x001B_[31;1mGet-ChildItem: _x001B_[0m_x000D__x000A_</S>' +
  '<S S="Error">_x001B_[31;1m_x001B_[36;1mLine |_x001B_[0m_x000D__x000A_</S>' +
  '<S S="Error">_x001B_[31;1m_x001B_[36;1m   3 | _x001B_[0m _x001B_[36;1mGet-ChildItem /nope_x001B_[0m_x000D__x000A_</S>' +
  '<S S="Error">_x001B_[31;1m_x001B_[36;1m     | _x001B_[31;1m ~~~~~~~~~~_x001B_[0m_x000D__x000A_</S>' +
  '<S S="Error">_x001B_[31;1m找不到路径"D:\\definitely\\not\\here\\xyz"，因为该路径不存在。_x001B_[0m_x000D__x000A_</S>' +
  '</Objs>'

describe('decodeShellOutput', () => {
  it('makes a real pwsh error stream readable', () => {
    const out = decodeShellOutput(REAL_CLIXML_STDERR)
    // The sentences PowerShell wrote are present, as lines.
    expect(out).toContain('找不到路径"D:\\definitely\\not\\here\\xyz"，因为该路径不存在。')
    expect(out).toContain('Get-ChildItem:')
    // And none of the wire form survives.
    expect(out).not.toContain('CLIXML')
    expect(out).not.toContain('<Objs')
    expect(out).not.toContain('<S S=')
    expect(out).not.toContain('_x001B_')
    expect(out).not.toContain('_x000D_')
    expect(out).not.toContain('_x000A_')
    // Escapes became real line breaks, not literal ones.
    expect(out.split('\n').length).toBeGreaterThan(1)
  })

  it('expands the escaping even when there is no CLIXML envelope', () => {
    expect(decodeShellOutput('a_x000A_b_x000D__x000A_c')).toBe('a\nb\nc')
  })

  it('expands a general _xHHHH_ code point, not just the common ones', () => {
    expect(decodeShellOutput('arrow _x2192_ here')).toBe('arrow → here')
  })

  it('strips ANSI colour left by a native tool', () => {
    expect(decodeShellOutput('\u001b[31;1mred\u001b[0m plain')).toBe('red plain')
  })

  it('leaves ordinary output exactly as it was', () => {
    // The overwhelmingly common case must not be reinterpreted.
    expect(decodeShellOutput('src/app.ts\nsrc/main.ts\n')).toBe('src/app.ts\nsrc/main.ts')
  })

  it('drops the blank lines a wrapped error stream leaves behind', () => {
    expect(
      decodeShellOutput('<Objs><S S="Error">one_x000D__x000A_</S><S S="Error"></S></Objs>'),
    ).toBe('one')
  })

  it('handles empty input', () => {
    expect(decodeShellOutput('')).toBe('')
  })
})

describe('capHeadTail', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n')

  it('leaves short output alone', () => {
    const r = capHeadTail('a\nb', 100)
    expect(r).toEqual({ text: 'a\nb', cut: false })
  })

  it('keeps BOTH ends when it has to cut', () => {
    // Keeping only the head is what lost the conclusion of a long error: the
    // reason in a stack trace or a compiler diagnostic is at the END.
    const r = capHeadTail(lines(400), 200)
    expect(r.cut).toBe(true)
    expect(r.text).toContain('line 1')
    expect(r.text).toContain('line 400')
    expect(r.text).toMatch(/truncated/i)
  })

  it('stays within the budget it was given', () => {
    const r = capHeadTail('x'.repeat(5000), 300)
    expect(r.text.length).toBeLessThanOrEqual(300)
  })

  it('says how much was dropped, so the reader knows something is missing', () => {
    const r = capHeadTail(lines(400), 200)
    expect(r.text).toMatch(/\d+/)
    expect(r.text).toMatch(/truncated/i)
  })
})
