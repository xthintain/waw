import { beforeEach, describe, expect, it } from 'vitest'
import type { Action } from '../store'
import type { ParallelTask } from './parallel-types'
import {
  applyParallelChildBlock,
  applyParallelMerged,
  applyParallelRemoved,
  applyParallelTask,
  dismissParallelCard,
  getParallelChildBlocks,
  getParallelTasks,
  isParallelCardDismissed,
  isParallelChild,
  resetParallelStore,
} from './parallel-store'
import { dispatchTuiAgentEvent, resetTuiFeedMapSeq } from './tui-feed-map'

function task(overrides: Partial<ParallelTask> = {}): ParallelTask {
  return {
    id: 'child-1',
    parentId: 'main-1',
    title: '并行 · 修测试',
    prompt: '修测试',
    status: 'running',
    createdAt: 1,
    startedAt: 1,
    files: [],
    conflicts: [],
    locks: [],
    summarySource: 'none',
    ...overrides,
  }
}

describe('parallel store', () => {
  beforeEach(() => resetParallelStore())

  it('groups children under their parent and keeps order', () => {
    applyParallelTask(task({ id: 'b', createdAt: 2 }))
    applyParallelTask(task({ id: 'a', createdAt: 1 }))
    applyParallelTask(task({ id: 'other', parentId: 'main-2', createdAt: 1 }))
    expect(getParallelTasks('main-1').map((t) => t.id)).toEqual(['a', 'b'])
    expect(getParallelTasks('main-2').map((t) => t.id)).toEqual(['other'])
  })

  it('marks a merged child and preserves its status', () => {
    applyParallelTask(task({ status: 'done' }))
    applyParallelMerged('main-1', 'child-1')
    const merged = getParallelTasks('main-1')[0]
    expect(merged?.mergedAt).toBeTypeOf('number')
    expect(merged?.status).toBe('done')
  })

  it('does not let a cold done snapshot overwrite a live child', () => {
    applyParallelTask(task({ status: 'running' }))
    applyParallelTask(task({ status: 'done' }))
    expect(getParallelTasks('main-1')[0]?.status).toBe('running')
  })

  it('removes a child from its parent and forgets its blocks', () => {
    applyParallelTask(task())
    applyParallelChildBlock('child-1', { kind: 'text', text: 'hi' })
    applyParallelRemoved('child-1')
    expect(getParallelTasks('main-1')).toEqual([])
    expect(getParallelChildBlocks('child-1')).toEqual([])
  })

  it('dismisses only the transcript card, leaving the child in the rail', () => {
    applyParallelTask(task({ status: 'done' }))
    applyParallelMerged('main-1', 'child-1')
    expect(isParallelCardDismissed('child-1')).toBe(false)

    dismissParallelCard('child-1')
    dismissParallelCard('child-1') // double click is harmless
    expect(isParallelCardDismissed('child-1')).toBe(true)
    // Closing the card is not deleting the record: the drawer still has it.
    expect(getParallelTasks('main-1').map((t) => t.id)).toEqual(['child-1'])

    // Reset models a fresh process; node has no localStorage, so the view is clean.
    resetParallelStore()
    expect(isParallelCardDismissed('child-1')).toBe(false)
  })

  it('routes a child run into its own store, not the main transcript', () => {
    applyParallelTask(task())
    expect(isParallelChild('child-1')).toBe(true)
    const actions: Action[] = []
    dispatchTuiAgentEvent(
      {
        type: 'block',
        sessionId: 'child-1',
        block: { kind: 'text', text: '子会话输出' },
      },
      (action) => actions.push(action),
      { sessionId: 'main-1', pendingTools: [] },
    )
    expect(actions).toEqual([])
    expect(getParallelChildBlocks('child-1')).toEqual([{ kind: 'text', text: '子会话输出' }])
    resetTuiFeedMapSeq()
  })
})
