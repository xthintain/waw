/**
 * The row budget's wrap count must equal what Ink actually draws.
 *
 * Found by replaying a stored session in a real PTY: the body band overflowed its
 * box by a row and printed on the frame's bottom border. The old rule was
 * `ceil(strWidth / columns)`, which assumes the wrapper fills every row to its
 * last column. Ink wraps with `wrap-ansi` at WORD boundaries, so a line whose
 * last word does not fit leaves a ragged edge and takes one MORE row: a
 * 197-column line at 99 columns is 2 by the ceil rule, 3 on screen.
 *
 * These cases are driven through real Ink (`mountInWindow`), not through the
 * estimator, so the test fails if Ink's wrapping ever changes shape.
 */
import { describe, expect, it } from 'vitest'
import { Box, Text } from 'ink'
import { createElement as h } from 'react'
import { lineRows, strWidth } from '../src/lib/ea-width.js'
import { mountInWindow } from './render-real.js'

async function rowsDrawn(s: string, width: number): Promise<number> {
  const t = await mountInWindow(
    width,
    40,
    h(Box, { flexDirection: 'column', width }, [h(Text, { key: 't' }, s)]),
  )
  const rows = t.rows()
  t.unmount()
  let last = rows.length - 1
  while (last > 0 && !(rows[last] ?? '').trim()) last--
  return last + 1
}

const CASES = [
  // The measured failure: Chinese prose with Latin terms. 197 columns at 99/100.
  '  - 逐文件核对：执行 sha256sumLC_ALL=C sort 后做 diff，101 个文件中只有 ./.git/index 的哈希不同，这是索引里的 stat 缓存差异；远端 git status -sb 显示 main...origin/main，git fsck 无输出（无损坏）。',
  '  - 校验通过：两端 git rev-parse HEAD 均为 8585919ffda867a11bd4c57b250f7c1da6ea685b，文件数均为 101，du -sb 均为 19788509 字节。',
  // Pure ASCII with words: the ragged edge case in its simplest form.
  'aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj',
  // One unbreakable word, longer than the row: `wrapWord`'s hard split.
  'x'.repeat(37),
  // Leading spaces are preserved (`trim: false`), so the indent eats a column.
  '    indented words that wrap somewhere',
  // A blank line still occupies a row.
  '',
]

describe('lineRows matches the renderer', () => {
  for (const width of [20, 33, 40, 99, 100]) {
    it(`agrees at ${width} columns`, { timeout: 120_000 }, async () => {
      for (const s of CASES) {
        const drawn = await rowsDrawn(s, width)
        expect(
          lineRows(s, width),
          `${JSON.stringify(s)} at ${width} (strWidth ${strWidth(s)})`,
        ).toBe(drawn)
      }
    })
  }

  it('keeps the unbounded behaviour without a width', () => {
    expect(lineRows('a'.repeat(200))).toBe(1)
    expect(lineRows('a'.repeat(200), 0)).toBe(1)
    expect(lineRows('', 40)).toBe(1)
  })
})
