/**
 * The timeline store only mirrors what the host says, but two things are easy
 * to get wrong and expensive: a slow reply overwriting a newer list (the
 * sidebar would show the state from before the user's last action), and a fork
 * depth that ignores the parent chain (a branch would render on the trunk).
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('./tui-host-api', () => ({
  tuiTreeNodes: vi.fn(),
  tuiTreeSnapshot: vi.fn(),
  tuiTreeRestore: vi.fn(),
}))

import { tuiTreeNodes, tuiTreeSnapshot } from './tui-host-api'
import {
  closeNodeTree,
  loadTree,
  nodeTreeUi,
  openNodeTree,
  setNodeTreeLayout,
  snapshotTree,
  treeRows,
  treeState,
} from './tree-store'
import type { TuiTimelineNode } from './tui-types'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function node(over: Partial<TuiTimelineNode> & { id: string }): TuiTimelineNode {
  return {
    branch: 'main',
    seq: 1,
    message: over.id,
    timeMs: 0,
    kind: 'native',
    restorable: true,
    sessionId: null,
    ...over,
  }
}

describe('treeRows', () => {
  it('orders newest first and marks the checked-out node', () => {
    const rows = treeRows(
      [
        node({ id: 'a', timeMs: 1 }),
        node({ id: 'b', timeMs: 2, parentId: 'a' }),
        node({ id: 'c', timeMs: 3, parentId: 'b' }),
      ],
      'b',
    )
    expect(rows.map((row) => row.node.id)).toEqual(['c', 'b', 'a'])
    expect(rows.find((row) => row.node.id === 'b')?.isHead).toBe(true)
    expect(rows.filter((row) => row.isHead)).toHaveLength(1)
  })

  it('indents a node whose parent sits on another branch', () => {
    const rows = treeRows(
      [
        node({ id: 'trunk', timeMs: 1 }),
        node({ id: 'second', timeMs: 2, parentId: 'trunk' }),
        node({ id: 'fork', timeMs: 3, parentId: 'trunk', branch: 'fork-trunk' }),
      ],
      'fork',
    )
    const depth = Object.fromEntries(rows.map((row) => [row.node.id, row.depth]))
    expect(depth).toEqual({ fork: 1, second: 0, trunk: 0 })
  })

  it('survives a parent that is missing from the list', () => {
    const rows = treeRows([node({ id: 'orphan', parentId: 'gone' })], '')
    expect(rows[0]?.depth).toBe(0)
  })
})

describe('loadTree', () => {
  it('keeps the newer reply when a slow one lands later', async () => {
    const slow = deferred<Awaited<ReturnType<typeof tuiTreeNodes>>>()
    const fast = deferred<Awaited<ReturnType<typeof tuiTreeNodes>>>()
    vi.mocked(tuiTreeNodes).mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise)

    const first = loadTree('p-race', '/tmp/a')
    const second = loadTree('p-race', '/tmp/a')
    fast.resolve({ ok: true, available: true, nodes: [node({ id: 'new' })], checkoutId: 'new' })
    await second
    slow.resolve({ ok: true, available: true, nodes: [node({ id: 'old' })], checkoutId: 'old' })
    await first

    expect(treeState('p-race').nodes.map((item) => item.id)).toEqual(['new'])
  })

  it('hides the entry when the host has no bdy-core build', async () => {
    vi.mocked(tuiTreeNodes).mockResolvedValueOnce({
      ok: false,
      available: false,
      message: 'bdy-core 未构建',
    })
    await loadTree('p-missing', '/tmp/b')
    expect(treeState('p-missing').available).toBe(false)
    expect(treeState('p-missing').error).toMatch(/bdy-core/)
  })

  it('treats an empty location as "no timeline" without asking the host', async () => {
    vi.mocked(tuiTreeNodes).mockClear()
    await loadTree('p-default', '  ')
    expect(tuiTreeNodes).not.toHaveBeenCalled()
    expect(treeState('p-default').available).toBe(false)
  })

  it('does not read over a mutation, unless the caller forces it', async () => {
    // A list requested before a snapshot would land after it and put the
    // pre-snapshot nodes back on the rail.
    vi.mocked(tuiTreeNodes).mockClear()
    const slowSnapshot = deferred<Awaited<ReturnType<typeof tuiTreeSnapshot>>>()
    vi.mocked(tuiTreeSnapshot).mockReturnValueOnce(slowSnapshot.promise)
    vi.mocked(tuiTreeNodes).mockResolvedValue({
      ok: true,
      available: true,
      nodes: [node({ id: 'stale' })],
      checkoutId: 'stale',
    })
    const snapshot = snapshotTree('p-busy-read', '/tmp/e', 'session-aaaaaaaa', 'x')
    await loadTree('p-busy-read', '/tmp/e')
    expect(tuiTreeNodes).not.toHaveBeenCalled()
    await loadTree('p-busy-read', '/tmp/e', { force: true })
    expect(tuiTreeNodes).toHaveBeenCalledTimes(1)
    slowSnapshot.resolve({ ok: true, available: true })
    await snapshot
  })
})

describe('node tree ui', () => {
  it('opens one project at a time and keeps the layout across closes', () => {
    openNodeTree('p-one', 'full')
    expect(nodeTreeUi()).toEqual({ projectId: 'p-one', layout: 'full' })
    closeNodeTree()
    expect(nodeTreeUi()).toEqual({ projectId: null, layout: 'full' })
    setNodeTreeLayout('panel')
    expect(nodeTreeUi().layout).toBe('panel')
  })
})

describe('snapshotTree', () => {
  it('stores the list the host returns and reports a fork', async () => {
    vi.mocked(tuiTreeSnapshot).mockResolvedValueOnce({
      ok: true,
      available: true,
      sessionId: 'session-aaaaaaaa',
      commitId: 'c9',
      forked: true,
      nodes: [node({ id: 'c9', parentId: 'c1', branch: 'fork-c1', timeMs: 9 })],
      checkoutId: 'c9',
    })
    const reply = await snapshotTree('p-snap', '/tmp/c', 'session-aaaaaaaa', 'a node')
    expect(reply).toMatchObject({ ok: true, forked: true, sessionId: 'session-aaaaaaaa' })
    expect(treeState('p-snap').checkoutId).toBe('c9')
    expect(treeState('p-snap').busy).toBe(false)
  })

  it('forwards an explicit parent, so a snapshot forks from an older node', async () => {
    vi.mocked(tuiTreeSnapshot).mockResolvedValueOnce({ ok: true, available: true })
    await snapshotTree('p-parent', '/tmp/f', 'session-aaaaaaaa', '分支', 'node-1')
    expect(tuiTreeSnapshot).toHaveBeenCalledWith({
      location: '/tmp/f',
      sessionId: 'session-aaaaaaaa',
      message: '分支',
      parentId: 'node-1',
    })
  })

  it('keeps the host message on refusal', async () => {
    vi.mocked(tuiTreeSnapshot).mockResolvedValueOnce({
      ok: false,
      available: true,
      message: '这个会话正在运行',
    })
    const reply = await snapshotTree('p-busy', '/tmp/d', 'session-aaaaaaaa', 'x')
    expect(reply.ok).toBe(false)
    expect(treeState('p-busy').error).toMatch(/正在运行/)
    expect(treeState('p-busy').busy).toBe(false)
  })
})
