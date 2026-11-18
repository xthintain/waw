/**
 * `ctrl+o` opens and closes a tool row's full output.
 *
 * A tool can return up to 32 KB, so the row draws a capped window and offers the
 * rest behind a key. Two properties matter: the toggle targets the row the user
 * is looking at (the LAST one), and it is a toggle — a second press puts the row
 * back, rather than walking a growing pile of expanded rows.
 */
import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const tool = (name: string, output?: string): StreamBlock => ({
  kind: 'tool',
  name,
  status: 'done',
  output,
})

/** Fold a list of blocks into the state the App would hold. */
const withBlocks = (blocks: StreamBlock[]) =>
  blocks.reduce((s, block) => appReducer(s, { type: 'append', block }), initialState())

const expandedOf = (s: ReturnType<typeof initialState>) =>
  s.blocks.map((b) => (b.kind === 'tool' ? (b.expanded ?? false) : null))

describe('reducer — ctrl+o toggles the last tool row', () => {
  it('expands the last tool row', () => {
    const s = appReducer(withBlocks([tool('a', 'x'), tool('b', 'y')]), { type: 'toolToggle' })
    // Only the LAST row opens; the earlier one is left alone.
    expect(expandedOf(s)).toEqual([false, true])
  })

  it('collapses it again on a second press', () => {
    let s = withBlocks([tool('a', 'x')])
    s = appReducer(s, { type: 'toolToggle' })
    s = appReducer(s, { type: 'toolToggle' })
    expect(expandedOf(s)).toEqual([false])
  })

  it('ignores non-tool blocks when finding the last row', () => {
    const s = appReducer(withBlocks([tool('a', 'x'), { kind: 'meta', text: 'note' }]), {
      type: 'toolToggle',
    })
    expect(expandedOf(s)).toEqual([true, null])
  })

  it('targets the last row the BAND draws, not the last in the transcript', () => {
    const base = withBlocks([tool('a', 'x'), tool('b', 'y'), tool('c', 'z')])
    // Only blocks 0..1 are on screen (the window is scrolled below block 2).
    const s = appReducer(base, { type: 'setVisibleLast', index: 1 })
    expect(expandedOf(appReducer(s, { type: 'toolToggle' }))).toEqual([false, true, false])
  })

  it('an explicit index wins - that is what a click sends', () => {
    const base = withBlocks([tool('a', 'x'), tool('b', 'y'), tool('c', 'z')])
    const s = appReducer(base, { type: 'toolToggle', index: 0 })
    expect(expandedOf(s)).toEqual([true, false, false])
  })

  it('a click on a card toggles THAT card, and a system line does nothing', () => {
    let s = withBlocks([tool('a', 'x'), { kind: 'meta', text: 'n' }, tool('b', 'y')])
    s = appReducer(s, { type: 'blockClick', index: 0 })
    expect(expandedOf(s)).toEqual([true, null, false])
    expect(appReducer(s, { type: 'blockClick', index: 1 })).toBe(s)
  })

  it('a click on reasoning opens it, and tapping inside does not close it', () => {
    let s = withBlocks([{ kind: 'thinking', text: 'a\nb', ms: 10 }])
    s = appReducer(s, { type: 'blockClick', index: 0 })
    expect(s.thinkView).toMatchObject({ index: 0, focus: true })
    // Tapping while reading must not dismiss the pager under the pointer.
    expect(appReducer(s, { type: 'blockClick', index: 0 })).toBe(s)
  })

  it('is a no-op when there is no tool row', () => {
    const s = appReducer(withBlocks([{ kind: 'meta', text: 'note' }]), { type: 'toolToggle' })
    expect(s.blocks).toHaveLength(1)
  })
})
