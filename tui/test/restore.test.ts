/**
 * Restoring a saved session into the view.
 *
 * `loadSession` can read a transcript off disk, but nothing put it on screen:
 * the reducer had no way to accept one, so both auto-restore and `/resume` were
 * unreachable. This pins the reducer half — what a restore does to the state.
 *
 * Restore REPLACES the transcript rather than appending: it is "open that
 * conversation", and the blocks on screen belong to the current one. Anything
 * mid-flight (a live thinking segment, scroll offset, an open palette) is
 * cleared too, since none of it describes the conversation being opened.
 */
import { describe, expect, it } from 'vitest'
import { appReducer, initialState } from '../src/ui-state/reducer.js'
import type { StreamBlock } from '../src/ui-state/model.js'

const withBlocks = (blocks: StreamBlock[]) =>
  blocks.reduce((s, block) => appReducer(s, { type: 'append', block }), initialState())

describe('restore — opening a saved conversation', () => {
  it('replaces the current transcript with the saved blocks', () => {
    const s = withBlocks([{ kind: 'text', text: 'current conversation' }])
    const restored = appReducer(s, {
      type: 'restore',
      blocks: [
        { kind: 'user', text: 'saved' },
        { kind: 'text', text: 'answer' },
      ],
    })
    const texts = restored.blocks.map((b) => ('text' in b ? b.text : ''))
    expect(texts).toContain('saved')
    expect(texts).toContain('answer')
    // The previous conversation must be gone, not appended to.
    expect(texts).not.toContain('current conversation')
  })

  it('settles the run state so the frame closes cleanly', () => {
    // A restored transcript is settled: nothing is streaming into it.
    const idle = appReducer(initialState(), { type: 'setAgentState', state: 'done' })
    const restored = appReducer(idle, { type: 'restore', blocks: [] })
    expect(restored.agentState).toBe('done')
  })

  it('does not claim a LIVE run is over just because a transcript was replaced', () => {
    // A background wake can start a turn while a resume read is in flight. The
    // run still exists in the feed, so marking the UI 'done' would both lie and
    // let its tokens through the mid-run guard for the rest of the turn.
    const running = appReducer(initialState(), { type: 'setAgentState', state: 'run' })
    const restored = appReducer(running, { type: 'restore', blocks: [] })
    expect(restored.agentState).toBe('run')
  })

  it('clears view state that belongs to the old conversation', () => {
    let s = withBlocks([{ kind: 'text', text: 'x'.repeat(500) }])
    s = appReducer(s, { type: 'scroll', delta: 10 })
    s = appReducer(s, { type: 'inputChar', ch: '/' })
    const restored = appReducer(s, { type: 'restore', blocks: [{ kind: 'text', text: 'new' }] })
    expect(restored.scroll).toBe(0)
    expect(restored.palette).toBeNull()
    expect(restored.hitl).toBeNull()
  })

  it('keeps the layout and metrics — the workspace did not change', () => {
    const s = withBlocks([])
    const restored = appReducer(s, { type: 'restore', blocks: [{ kind: 'text', text: 'x' }] })
    expect(restored.chipOrder).toEqual(s.chipOrder)
    expect(restored.metrics).toEqual(s.metrics)
  })

  it('accepts an empty transcript without inventing content', () => {
    const restored = appReducer(withBlocks([{ kind: 'text', text: 'old' }]), {
      type: 'restore',
      blocks: [],
    })
    expect(restored.blocks).toEqual([])
  })
})
