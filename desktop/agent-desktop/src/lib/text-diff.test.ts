import { describe, expect, it } from 'vitest'
import { diffLines } from './text-diff'

describe('diffLines', () => {
  it('reports nothing for identical text', () => {
    expect(diffLines('a\nb\n', 'a\nb\n').lines).toEqual([])
  })

  it('keeps context and marks added/deleted lines', () => {
    const result = diffLines('a\nb\nc\n', 'a\nB\nc\n')
    expect(result.complete).toBe(true)
    expect(result.lines.map((line) => line.kind)).toEqual([
      'hunk',
      'context',
      'delete',
      'add',
      'context',
    ])
    expect(result.lines.map((line) => line.text)).toContain('b')
  })

  it('treats an added file as all additions', () => {
    const result = diffLines('', 'one\ntwo\n')
    expect(result.lines.filter((line) => line.kind === 'add').map((line) => line.text)).toEqual([
      'one',
      'two',
    ])
  })

  it('refuses to build a table for a huge file', () => {
    const huge = Array.from({ length: 900 }, (_, i) => `line ${i}`).join('\n')
    const result = diffLines('', huge)
    expect(result.complete).toBe(false)
    expect(result.lines[0]?.kind).toBe('note')
  })
})
