import { beforeEach, describe, expect, it } from 'vitest'
import type { DesignTree } from '@waw/shared-types'
import {
  designTreeAwaiting,
  getDesignTreeVersion,
  readDesignTreeFor,
  resetDesignTrees,
  syncDesignTreeFromServer,
} from './design-tree-store'

function tree(over: Partial<DesignTree> = {}): DesignTree {
  return {
    id: 't1',
    sessionId: 's1',
    title: '项目',
    status: 'active',
    nodes: [],
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

beforeEach(() => {
  resetDesignTrees()
})

describe('design tree store', () => {
  it('keys by session and keeps a revision from going backwards', () => {
    syncDesignTreeFromServer('s1', tree({ revision: 3 }))
    syncDesignTreeFromServer('s1', tree({ revision: 2, title: '旧' }))
    expect(readDesignTreeFor('s1')?.revision).toBe(3)
    expect(readDesignTreeFor('s2')).toBeNull()
  })

  it('accepts a same-revision verification update that is newer', () => {
    const before = getDesignTreeVersion()
    syncDesignTreeFromServer('s1', tree())
    syncDesignTreeFromServer(
      's1',
      tree({
        verification: {
          status: 'running',
          at: '2026-01-02T00:00:00.000Z',
          revision: 1,
          checked: 0,
          issues: [],
        },
        updatedAt: '2026-01-02T00:00:00.000Z',
      }),
    )
    expect(readDesignTreeFor('s1')?.verification?.status).toBe('running')
    expect(getDesignTreeVersion()).toBeGreaterThan(before)
  })

  it('counts nodes waiting for the user', () => {
    syncDesignTreeFromServer(
      's1',
      tree({
        nodes: [
          {
            id: 'a',
            parentId: null,
            kind: 'module',
            title: 'A',
            tag: 't',
            status: 'awaiting_confirmation',
            order: 0,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            id: 'b',
            parentId: null,
            kind: 'module',
            title: 'B',
            tag: 't',
            status: 'done',
            order: 1,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
    )
    expect(designTreeAwaiting('s1')).toBe(1)
    expect(designTreeAwaiting('s2')).toBe(0)
  })

  it('clears a tree when the host says it is gone', () => {
    syncDesignTreeFromServer('s1', tree())
    syncDesignTreeFromServer('s1', null)
    expect(readDesignTreeFor('s1')).toBeNull()
  })

  it('does not hand out its internal copy', () => {
    syncDesignTreeFromServer('s1', tree())
    const read = readDesignTreeFor('s1')
    if (read) read.title = '改坏了'
    expect(readDesignTreeFor('s1')?.title).toBe('项目')
  })
})
