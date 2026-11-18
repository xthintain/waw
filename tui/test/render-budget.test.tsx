/**
 * The window must never draw MORE rows than `fitStream` budgeted.
 *
 * Found in a real PTY: scrolling a stored session printed one row on the frame's
 * bottom border, and the terminal kept whatever had been there. Three separate
 * causes, all pinned here:
 *
 *  1. `lineRows` estimated wraps as `ceil(strWidth / columns)` while Ink breaks at
 *     WORD boundaries (`wrap-ansi`), so a long mixed CJK/Latin line was charged 2
 *     rows and drawn in 3. Its own test compares the count to real Ink output.
 *  2. `clipTop`/`clipBottom` reached only the `text` and thinking-window branches.
 *     A user message, turn rail, tool card, system line or COLLAPSED thinking row
 *     at the window's edge drew whole regardless of the cut.
 *  3. The tool card's rail prefix lived outside the card, so an empty card still
 *     rendered one row (a bare rail).
 *
 * The assertion is the renderer's own output against the budget - not a model of
 * it - so a fourth cause of the same shape fails here without being anticipated.
 */
import { describe, it } from 'vitest'
import { Box } from 'ink'
import { createElement as h } from 'react'
import { Stream, fitStream, thinkCtxDefault } from '../src/stream/Stream.js'
import { mountInWindow } from './render-real.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const body =
  '这一段是正文，用来把每一轮撑出几行，这样滚动到边界时能看到换轮的三行空白和上边缘裁剪。'.repeat(2)
const turn = (n: number): StreamBlock[] => [
  { kind: 'user', text: `第 ${n} 问：这一段用户消息用来验证换轮间距` },
  { kind: 'open', label: `turn · ${n}` },
  { kind: 'text', text: body },
  {
    kind: 'close',
    label: 'done',
    stats: { durationMs: 1000, llmMs: 900, toolMs: 0, toolCount: 0 },
  },
]

const toolHeavy: StreamBlock[] = [
  { kind: 'user', text: '跑几个命令看看' },
  { kind: 'open', label: 'turn · 1' },
  {
    kind: 'tool',
    name: 'shell::exec',
    status: 'done',
    durationMs: 42,
    note: 'git status --short',
    output: Array.from({ length: 12 }, (_, i) => `row ${i}`).join('\n'),
  },
  { kind: 'meta', text: '1 file · +1 −1' },
  {
    kind: 'tool',
    name: 'fs::read',
    status: 'err',
    durationMs: 3,
    hooks: [{ pluginId: 'p', name: 'SyntaxGuard', status: 'fail' }],
  },
  { kind: 'text', text: body },
  {
    kind: 'close',
    label: 'done',
    stats: { durationMs: 1000, llmMs: 900, toolMs: 0, toolCount: 2 },
  },
  { kind: 'user', text: '再来' },
  { kind: 'open', label: 'turn · 2' },
  { kind: 'thinking', text: 'x'.repeat(300), ms: 900 },
  { kind: 'text', text: 'ok' },
  { kind: 'close', label: 'done', stats: { durationMs: 100, llmMs: 90, toolMs: 0, toolCount: 0 } },
]

async function drawnRows(blocks: StreamBlock[], C: number, budget: number, scroll: number) {
  const f = fitStream(blocks, budget, scroll, C, thinkCtxDefault)
  const t = await mountInWindow(
    C,
    200,
    h(Box, { flexDirection: 'column', width: C }, [
      h(Stream, {
        key: 's',
        blocks: f.blocks,
        air: f.air,
        clipTop: f.clipTop,
        clipBottom: f.clipBottom,
        firstIndex: f.firstIndex,
        columns: C,
      }),
    ]),
  )
  const rows = t.rows()
  t.unmount()
  let last = rows.length - 1
  while (last > 0 && !(rows[last] ?? '').trim()) last--
  return { drawn: last + 1, fit: f }
}

const CASES: { name: string; blocks: StreamBlock[]; C: number }[] = [
  { name: 'turns', blocks: [...turn(1), ...turn(2), ...turn(3)], C: 100 },
  { name: 'tools', blocks: toolHeavy, C: 96 },
]

describe('renderer vs budget', () => {
  for (const c of CASES) {
    it(`${c.name}: never draws more rows than the budget`, { timeout: 240_000 }, async () => {
      const problems: string[] = []
      for (let budget = 4; budget <= 30; budget += 2) {
        for (let scroll = 0; scroll <= 60; scroll += 3) {
          const { drawn, fit } = await drawnRows(c.blocks, c.C, budget, scroll)
          if (drawn > budget) {
            problems.push(
              `budget=${budget} scroll=${scroll} drawn=${drawn} first=${fit.firstIndex} kinds=${fit.blocks
                .map((b) => b.kind)
                .join(',')} clip=${fit.clipTop}/${fit.clipBottom} air=${JSON.stringify(fit.air)}`,
            )
          }
        }
      }
      // eslint-disable-next-line no-console
      console.log(
        `\n[${c.name}] ${problems.length} overflow(s)\n${problems.slice(0, 6).join('\n')}`,
      )
      if (problems.length) throw new Error(problems[0])
    })
  }
})
