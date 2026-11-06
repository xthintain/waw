import { describe, expect, it } from 'vitest'
import { changeBar, changeTotals, mergeChanges, parseEditNote, splitPath } from './file-edits'

describe('parseEditNote', () => {
  it('parses the CLI tally into rows', () => {
    expect(parseEditNote('改动文件：\n  src/a.ts  +12 -3\n  src/b.ts  +0 -0')).toEqual([
      { path: 'src/a.ts', added: 12, removed: 3 },
      { path: 'src/b.ts', added: 0, removed: 0 },
    ])
  })

  it('keeps paths that contain spaces', () => {
    expect(parseEditNote('改动文件:\n  quiz/test bar.py  +254 -0')).toEqual([
      { path: 'quiz/test bar.py', added: 254, removed: 0 },
    ])
  })

  it('ignores anything that is not a tally', () => {
    expect(parseEditNote('已压缩 3 条历史')).toBeNull()
    expect(parseEditNote('改动文件：')).toBeNull()
  })
})

describe('mergeChanges', () => {
  it('sums rows for the same path without reordering', () => {
    expect(
      mergeChanges(
        [
          { path: 'a', added: 1, removed: 0 },
          { path: 'b', added: 2, removed: 1 },
        ],
        [
          { path: 'b', added: 3, removed: 1 },
          { path: 'c', added: 0, removed: 4 },
        ],
      ),
    ).toEqual([
      { path: 'a', added: 1, removed: 0 },
      { path: 'b', added: 5, removed: 2 },
      { path: 'c', added: 0, removed: 4 },
    ])
  })
})

describe('change totals and bars', () => {
  const rows = [
    { path: 'src/a.ts', added: 30, removed: 10 },
    { path: 'src/b.ts', added: 0, removed: 10 },
  ]

  it('counts files and both sides of the delta', () => {
    expect(changeTotals(rows)).toEqual({ files: 2, added: 30, removed: 20 })
  })

  it('scales every row against the largest change', () => {
    const max = 40
    expect(changeBar(rows[0]!, max)).toEqual({ added: 0.75, removed: 0.25 })
    expect(changeBar(rows[1]!, max)).toEqual({ added: 0, removed: 0.25 })
    expect(changeBar({ path: 'z', added: 0, removed: 0 }, max)).toEqual({ added: 0, removed: 0 })
  })

  it('splits a path into a dimmed directory and the file name', () => {
    expect(splitPath('quiz/tests/test_bar.py')).toEqual({
      dir: 'quiz/tests/',
      name: 'test_bar.py',
    })
    expect(splitPath('README.md')).toEqual({ dir: '', name: 'README.md' })
  })
})
