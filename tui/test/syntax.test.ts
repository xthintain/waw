/**
 * Syntax highlighting for fenced code.
 *
 * Tokenises ONE line of code into toned segments. The rules are deliberately
 * shallow — keywords, names, strings, numbers, comments, and everything else
 * left as punctuation in the body ink. A terminal line is ~100 columns; a
 * parser that chases nested template literals or multi-line raw strings buys
 * accuracy nobody can see and risks mangling the text it is meant to decorate.
 *
 * The one hard invariant, checked at the bottom: highlighting NEVER changes the
 * characters. `annotate()` output is both the render source AND the row budget,
 * so a highlighter that eats or adds a character puts the frame height wrong.
 */
import { describe, expect, it } from 'vitest'
import { highlight, isHighlighted } from '../src/stream/syntax.js'

/** Only the toned tokens, as [tone, text] — the shape assertions read. */
const toks = (line: string, lang: string) =>
  highlight(line, lang).map((s) => [s.tone, s.text] as const)

/** The text back, with no other claim — used for the invariant tests. */
const textOf = (line: string, lang: string) =>
  highlight(line, lang)
    .map((s) => s.text)
    .join('')

describe('syntax — keywords are the skeleton', () => {
  it('tones Python keywords, leaving names their own tone', () => {
    expect(toks('import random', 'python')).toEqual([
      ['kw', 'import'],
      ['text', ' '],
      ['name', 'random'],
    ])
    expect(toks('def roll(n):', 'python').filter(([t]) => t === 'kw')).toEqual([['kw', 'def']])
  })

  it('tones Java keywords', () => {
    const t = toks('public static void main(String[] args) {', 'java')
    expect(t.filter(([x]) => x === 'kw').map(([, s]) => s)).toEqual(['public', 'static', 'void'])
  })

  it('tones Rust keywords', () => {
    const t = toks('pub fn main() -> i32 {', 'rust')
    expect(t.filter(([x]) => x === 'kw').map(([, s]) => s)).toEqual(['pub', 'fn'])
  })

  it('tones Go keywords', () => {
    const t = toks('func main() {', 'go')
    expect(t.filter(([x]) => x === 'kw').map(([, s]) => s)).toEqual(['func'])
  })

  it('tones JS/TS keywords', () => {
    for (const lang of ['js', 'ts']) {
      const t = toks('const x = await fetch()', lang)
      expect(t.filter(([x]) => x === 'kw').map(([, s]) => s)).toEqual(['const', 'await'])
    }
  })

  it('accepts the common aliases for each language', () => {
    for (const a of ['py', 'python']) expect(isHighlighted(a)).toBe(true)
    for (const a of ['js', 'javascript']) expect(isHighlighted(a)).toBe(true)
    for (const a of ['ts', 'typescript']) expect(isHighlighted(a)).toBe(true)
    for (const a of ['rs', 'rust']) expect(isHighlighted(a)).toBe(true)
    for (const a of ['go', 'golang']) expect(isHighlighted(a)).toBe(true)
    for (const a of ['java']) expect(isHighlighted(a)).toBe(true)
  })

  it('leaves an unknown language alone rather than guessing', () => {
    expect(isHighlighted('mermaid')).toBe(false)
    const t = toks('graph TD; A-->B', 'mermaid')
    expect(t.every(([tone]) => tone === 'text')).toBe(true)
    // An empty or absent tag is the same case.
    expect(toks('anything', '').every(([tone]) => tone === 'text')).toBe(true)
  })

  it('does not treat a keyword substring as a keyword', () => {
    // `information` starts with `in`; `classic` with `class`.
    const t = toks('information = classic', 'python')
    expect(t.some(([tone]) => tone === 'kw')).toBe(false)
  })
})

describe('syntax — literals and comments', () => {
  it('tones a string, including the quotes', () => {
    expect(toks('x = "hello"', 'python')).toContainEqual(['str', '"hello"'])
    expect(toks("x = 'hi'", 'js')).toContainEqual(['str', "'hi'"])
  })

  it('tones a JS/TS template literal whole', () => {
    expect(toks('fetch(`/api/users/${id}`)', 'ts')).toContainEqual(['str', '`/api/users/${id}`'])
  })

  it('tones numbers, but not digits inside a name', () => {
    expect(toks('x = 42', 'python')).toContainEqual(['num', '42'])
    expect(toks('x = 1.5e3', 'python')).toContainEqual(['num', '1.5e3'])
    expect(toks('utf8_decode', 'python').some(([tone]) => tone === 'num')).toBe(false)
  })

  it('tones a comment to the end of the line, per language', () => {
    expect(toks('# pick a seed', 'python')).toEqual([['comment', '# pick a seed']])
    expect(toks('// note', 'go')).toEqual([['comment', '// note']])
    expect(toks('// note', 'rust')).toEqual([['comment', '// note']])
    expect(toks('// note', 'java')).toEqual([['comment', '// note']])
    expect(toks('// note', 'ts')).toEqual([['comment', '// note']])
  })

  it('does not start a comment inside a string', () => {
    // The `#` is inside quotes, so it is part of the string, not a comment.
    const t = toks('x = "a # b"', 'python')
    expect(t.some(([tone]) => tone === 'comment')).toBe(false)
    expect(t).toContainEqual(['str', '"a # b"'])
  })
})

describe('syntax — highlighting never changes the text', () => {
  const CASES: [string, string][] = [
    ['import random', 'python'],
    ['def roll(n: int) -> int:', 'python'],
    ['    return random.randint(1, n)', 'python'],
    ['# pick a seed', 'python'],
    ['pub fn main() -> i32 {', 'rust'],
    ['func main() {', 'go'],
    ['const r = await fetch(`/api/users/${id}`)', 'ts'],
    ['public static void main(String[] args) {', 'java'],
    ['x = 1.5e3  # trailing', 'python'],
    ['if (!res.ok) throw new Error("failed")', 'js'],
    ['graph TD; A-->B', 'mermaid'],
    ['', 'python'],
  ]

  it('rejoins to exactly the input line', () => {
    for (const [line, lang] of CASES) {
      expect(textOf(line, lang), `${lang}: ${line}`).toBe(line)
    }
  })

  it('tones nothing but leaves the line intact for unknown languages', () => {
    expect(textOf('some :: odd :: thing', 'unknownlang')).toBe('some :: odd :: thing')
  })
})
