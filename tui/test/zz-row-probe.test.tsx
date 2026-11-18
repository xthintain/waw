/* Scratch: does a long, truncated tool row charge more rows than it draws? */
import { describe, it } from 'vitest'
import { Box } from 'ink'
import { createElement as h } from 'react'
import { Stream, blockRowHeights, thinkCtxDefault } from '../src/stream/Stream.js'
import { mountInWindow } from './render-real.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const long = (n: number) =>
  `cd ~/gitRepo/cc-remote-agent && LC_ALL=C find . -type f -exec sha256sum {} + | LC_ALL=C sort -k2 > /tmp/${'x'.repeat(n)}.txt`

const CASES: { name: string; b: StreamBlock }[] = [
  {
    name: 'long note',
    b: {
      kind: 'tool',
      name: 'shell::exec',
      status: 'done',
      durationMs: 42,
      note: long(40),
      output: 'a\nb',
    },
  },
  {
    name: 'long output line',
    b: { kind: 'tool', name: 'shell::exec', status: 'done', output: long(40) },
  },
  { name: 'short', b: { kind: 'tool', name: 'fs::read', status: 'done', output: 'ok' } },
  { name: 'user long', b: { kind: 'user', text: long(40) } },
  { name: 'meta long', b: { kind: 'meta', text: 'x '.repeat(80) } },
  {
    name: 'close',
    b: {
      kind: 'close',
      label: 'done',
      stats: { durationMs: 1, llmMs: 1, toolMs: 0, toolCount: 0 },
    },
  },
]

describe('row probe', () => {
  it('measures', { timeout: 120_000 }, async () => {
    for (const C of [60, 100]) {
      for (const c of CASES) {
        const measured = blockRowHeights(c.b, 0, C, thinkCtxDefault).reduce((a, n) => a + n, 0)
        const t = await mountInWindow(
          C,
          30,
          h(Box, { flexDirection: 'column', width: C }, [
            h(Stream, { key: 's', blocks: [c.b], columns: C, firstIndex: 0 }),
          ]),
        )
        const rows = t.rows()
        t.unmount()
        let last = rows.length - 1
        while (last > 0 && !(rows[last] ?? '').trim()) last--
        const drawn = last + 1
        // eslint-disable-next-line no-console
        console.log(
          `C=${C} ${c.name.padEnd(18)} measured=${measured} drawn=${drawn}${measured !== drawn ? '  <-- DIFF' : ''}`,
        )
      }
    }
  })
})
