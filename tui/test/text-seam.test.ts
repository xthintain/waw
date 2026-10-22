/**
 * Consecutive text blocks must not fuse at their seam.
 *
 * The reducer concatenates adjacent text blocks with `last.text + b.text` and no
 * separator (it merges streaming deltas into one block). That is right for a
 * delta continuation and wrong for the seam between two independently-authored
 * blocks: a block ending in a ``` fence followed by one opening a fence renders
 * as "``````ts" — two boundaries melted into one line, so the fence detection
 * downstream sees neither.
 */
import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'

const appendText = (state: ReturnType<typeof initialState>, text: string) =>
  appReducer(state, { type: 'append', block: { kind: 'text', text } })

describe('reducer — the seam between consecutive text blocks', () => {
  it('does not fuse a closing fence with the next block opening fence', () => {
    let s = initialState()
    s = appendText(s, '```python\nx = 1\n```')
    s = appendText(s, '```ts\nlet y = 2\n```')

    const texts = s.blocks.filter((b) => b.kind === 'text').map((b) => b.text)
    // Either the two blocks stayed separate, or their join kept a line break
    // between the fences. What must never appear is "``````ts".
    const joined = texts.join('\n')
    expect(joined).not.toContain('````')
    expect(joined).toContain('```\n```ts')
  })

  it('still merges a streaming delta into one block', () => {
    // The merge exists so per-chunk deltas do not become one block each.
    let s = initialState()
    s = appendText(s, 'Hello')
    s = appendText(s, ', world')
    const texts = s.blocks.filter((b) => b.kind === 'text')
    expect(texts).toHaveLength(1)
    expect(texts[0]!.text).toBe('Hello, world')
  })
})
