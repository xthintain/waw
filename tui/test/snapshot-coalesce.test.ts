/**
 * The saved transcript must be COALESCED, not the raw delta stream.
 *
 * The kernel pushes one block per streamed delta — correct, because the UI
 * merges consecutive text into one growing paragraph as it draws. But that same
 * array is what `onTurnEnd` snapshots, so every session file recorded one line
 * per token: a 274-character answer was saved as 56 blocks. The file is bloated,
 * and a restore has to re-merge work the save should have done once.
 *
 * Coalescing at the snapshot is the fix: the live stream keeps its deltas (the
 * renderer depends on them), and what lands on disk is what the reader saw.
 */
import { describe, expect, it } from 'vitest'
import { coalesceBlocks } from '../src/agent/snapshot.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const text = (t: string): StreamBlock => ({ kind: 'text', text: t })

describe('coalesceBlocks — one block per thing that happened', () => {
  it('merges a run of streamed text deltas into one block', () => {
    const out = coalesceBlocks([text('I'), text(" don't"), text(' know')])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: 'text', text: "I don't know" })
  })

  it('keeps a `#` comment from being glued to the fence that follows', () => {
    // Two independently-authored blocks must keep their seam — the fence reader
    // needs the boundary, and joining raw fuses "```" with "```ts".
    const out = coalesceBlocks([text('```python\nx = 1\n```'), text('```ts\nlet y = 2\n```')])
    const flat = out.map((b) => ('text' in b ? b.text : '')).join('\n')
    expect(flat).not.toContain('````')
  })

  it('does not merge across a non-text block', () => {
    const out = coalesceBlocks([
      text('before'),
      { kind: 'tool', name: 'shell::exec', status: 'done' },
      text('after'),
    ])
    expect(out).toHaveLength(3)
    expect(out.map((b) => b.kind)).toEqual(['text', 'tool', 'text'])
  })

  it('merges thinking deltas into one segment, like text', () => {
    const out = coalesceBlocks([
      { kind: 'thinking', text: 'let me' },
      { kind: 'thinking', text: ' think' },
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ kind: 'thinking', text: 'let me think' })
  })

  it('keeps the thinking segment span when merging', () => {
    const out = coalesceBlocks([
      { kind: 'thinking', text: 'a' },
      { kind: 'thinking', text: 'b', ms: 4200 },
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ text: 'ab', ms: 4200 })
  })

  it('leaves an already-coalesced transcript untouched', () => {
    const blocks: StreamBlock[] = [
      { kind: 'user', text: 'hi' },
      text('one answer'),
      { kind: 'tool', name: 'x', status: 'done' },
    ]
    expect(coalesceBlocks(blocks)).toEqual(blocks)
  })

  it('handles an empty transcript', () => {
    expect(coalesceBlocks([])).toEqual([])
  })

  it('folds tool run → done for the same name (keeps parallel siblings)', () => {
    const out = coalesceBlocks([
      { kind: 'tool', name: 'misc::echo', status: 'run', intent: 'echo' },
      { kind: 'tool', name: 'misc::calc', status: 'run', intent: 'calc' },
      {
        kind: 'tool',
        name: 'misc::echo',
        status: 'done',
        intent: 'echo',
        output: 'hello',
      },
      {
        kind: 'tool',
        name: 'misc::calc',
        status: 'done',
        intent: 'calc',
        output: '42',
      },
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ name: 'misc::echo', status: 'done', output: 'hello' })
    expect(out[1]).toMatchObject({ name: 'misc::calc', status: 'done', output: '42' })
  })
})
