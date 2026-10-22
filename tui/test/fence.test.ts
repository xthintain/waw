/**
 * Fenced code in the stream: the fence is a BOUNDARY, not more markdown.
 *
 * Two bugs this file exists to pin, both from `annotate()` matching markdown
 * line-by-line with no idea it is inside a fence:
 *   1. a `#` comment in Python/shell matches the h1 rule and is drawn as a
 *      heading (accent bar + bold) — the comment is not a heading;
 *   2. text inside a fence is handed to `normalizeMarkdown`, whose
 *      over-matched-inline-code repair eats the backticks of a template
 *      literal — code content silently CHANGES, which is worse than a color.
 */
import { describe, expect, it } from 'vitest'
import { annotate, lineWidthText } from '../src/stream/annotate.js'

/** TIGHT output: leading is covered in its own block. */
const tight = (text: string, width?: number) => annotate(text, width, 1)
const flat = (text: string, width?: number) => tight(text, width).map(lineWidthText)

describe('annotate — a fence is a boundary, not markdown', () => {
  it('does not read a `#` comment inside a fence as a heading', () => {
    const l = tight('```python\n# pick a seed\n```')
    // The comment line is the middle one; it must carry NO heading bar.
    const comment = l.find((x) => lineWidthText(x).includes('pick a seed'))!
    expect(comment.prefix).toBe('')
    expect(comment.segs.some((s) => s.tone === 'heading')).toBe(false)
  })

  it('keeps a `#` heading OUTSIDE a fence as a heading', () => {
    const l = tight('outside\n```\ncode\n```\n# real heading')
    const head = l.find((x) => lineWidthText(x).includes('real heading'))!
    expect(head.prefix).toBe('┃ ')
    expect(head.segs[0]!.tone).toBe('heading')
  })

  it('keeps the backticks of a template literal intact', () => {
    // The over-matched-inline-code repair must not reach inside a fence.
    const src = '```ts\nconst r = await fetch(`/api/users/${id}`)\n```'
    expect(flat(src).some((t) => t.includes('`/api/users/${id}`'))).toBe(true)
  })

  it('does not merge two adjacent fences into one line', () => {
    // A trailing "```" line directly followed by an opening "```ts" is the shape
    // the reducer produces when it concatenates two consecutive text blocks
    // (`last.text + b.text` with no separator). The two fence lines must stay
    // separate lines, not fuse into "``````ts".
    const l = flat('```python\nx = 1\n```\n```ts\nlet y = 2\n```')
    expect(l.filter((t) => t.trim() === '```')).toHaveLength(2)
    expect(l.some((t) => t.includes('```ts'))).toBe(true)
    expect(l.some((t) => t.includes('````'))).toBe(false)
  })
})
