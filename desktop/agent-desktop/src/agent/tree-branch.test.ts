/**
 * Branch consumption drives the "blocking, then enter the fork" behaviour.
 *
 * The cases here are the promises that make it usable: an ordinary run end
 * stays quiet when no branch was created, the panel is showing while the node
 * is being made, the user lands on the fork's conversation without restoring
 * files, a live run is waited for rather than interrupted, and a replayed event
 * never drags the user back into a fork they already visited.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./tui-host-api', () => ({
  tuiTreePendingBranches: vi.fn(),
  tuiTreeConsumeBranches: vi.fn(),
  tuiTreeNodes: vi.fn(),
  tuiTreeSnapshot: vi.fn(),
  tuiTreeRestore: vi.fn(),
}))

vi.mock('./tree-bootstrap', () => ({ isBootstrapping: vi.fn(() => false) }))

import { emptySession } from '../fixtures'
import { initialState } from '../store/state'
import type { AppState, Project } from '../types'
import {
  tuiTreeConsumeBranches,
  tuiTreeNodes,
  tuiTreePendingBranches,
  tuiTreeRestore,
} from './tui-host-api'
import { closeNodeTree, nodeTreeUi } from './tree-store'
import {
  branchState,
  configureTreeBranch,
  noteTreeRunEnded,
  consumeBranchForks,
} from './tree-branch'
import type { TuiBranchFork, TuiTimelineNode } from './tui-types'

function project(id: string): Project {
  return {
    id,
    name: 'app',
    kind: 'tree',
    location: '/tmp/app',
    pinned: false,
    archived: false,
    createdAt: 1,
  }
}

function listedNode(over: TuiTimelineNode): TuiTimelineNode {
  return over
}

/**
 * Each test gets its own fork id: "already entered" is module state that
 * deliberately survives a replay, so a shared id would leak across cases.
 */
let forkSeq = 0
let fork: TuiBranchFork

function nextFork(): TuiBranchFork {
  forkSeq += 1
  return {
    nodeId: `n-fork-${forkSeq}`,
    branch: 'feature',
    parentId: 'n-main',
    baseSha: 'abc12345',
    timeMs: 5,
    message: 'Git 分支 feature 从 abc12345 分叉',
    sessionId: `sess-fork-${forkSeq}`,
  }
}

let state: AppState
let dispatch: ReturnType<typeof vi.fn>

function setState(projects: Project[], over: Partial<AppState> = {}): void {
  state = {
    ...initialState(),
    projects,
    sessions: projects.map((item) => ({
      ...emptySession(item.id, 'chat', `s-${item.id}`),
      bodyLoaded: true,
    })),
    activeSessionId: `s-${projects[0]?.id ?? 'none'}`,
    runsBySession: {},
    ...over,
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  fork = nextFork()
  setState([project('p-br1')])
  dispatch = vi.fn()
  configureTreeBranch({ dispatch, getState: () => state })
  closeNodeTree()
  vi.mocked(tuiTreeNodes).mockResolvedValue({
    ok: true,
    available: true,
    nodes: [
      listedNode({
        id: 'n-main',
        branch: 'main',
        seq: 1,
        message: 'init',
        timeMs: 1,
        kind: 'native',
        restorable: true,
        sessionId: 's-main',
      }),
      listedNode({
        id: fork.nodeId,
        parentId: 'n-main',
        branch: 'feature',
        seq: 1,
        message: fork.message,
        timeMs: 5,
        kind: 'native',
        restorable: true,
        sessionId: fork.sessionId,
        gitSha: 'abc12345',
      }),
    ],
    checkoutId: fork.nodeId,
  })
})

afterEach(() => {
  configureTreeBranch(null)
  vi.clearAllMocks()
})

describe('consumeBranchForks', () => {
  it('stays quiet when no branch was recorded', async () => {
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({ ok: true, pending: [] })

    await consumeBranchForks('p-br1', { autoEnter: true })

    expect(tuiTreeConsumeBranches).not.toHaveBeenCalled()
    expect(nodeTreeUi().projectId).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('shows the panel, consumes, then enters the fork conversation without restoring', async () => {
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({
      ok: true,
      pending: [{ branch: 'feature', baseSha: 'abc12345', nodeId: fork.nodeId, timeMs: 5 }],
      currentBranch: 'feature',
    })
    vi.mocked(tuiTreeConsumeBranches).mockResolvedValue({
      ok: true,
      forks: [fork],
      currentBranch: 'feature',
      live: false,
      liveSessions: [],
    })

    await consumeBranchForks('p-br1', { autoEnter: true })

    expect(tuiTreeConsumeBranches).toHaveBeenCalledWith({
      location: '/tmp/app',
      projectId: 'p-br1',
    })
    expect(dispatch).toHaveBeenCalledWith({
      type: 'attach-session',
      session: expect.objectContaining({ id: fork.sessionId, projectId: 'p-br1' }),
    })
    expect(dispatch).toHaveBeenCalledWith({ type: 'select-session', id: fork.sessionId })
    expect(dispatch).toHaveBeenCalledWith({ type: 'mode', mode: 'focus' })
    // The branch is already checked out: only the conversation moves.
    expect(tuiTreeRestore).not.toHaveBeenCalled()
    expect(nodeTreeUi().projectId).toBeNull()
    expect(branchState('p-br1').count).toBe(0)
  })

  it('never re-enters a fork a replayed event names again', async () => {
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({
      ok: true,
      pending: [{ branch: 'feature', baseSha: 'abc12345', nodeId: fork.nodeId, timeMs: 5 }],
      currentBranch: 'feature',
    })
    vi.mocked(tuiTreeConsumeBranches).mockResolvedValue({
      ok: true,
      forks: [fork],
      currentBranch: 'feature',
      live: false,
      liveSessions: [],
    })

    await consumeBranchForks('p-br1', { autoEnter: true })
    dispatch.mockClear()
    await consumeBranchForks('p-br1', { autoEnter: true })

    expect(dispatch).not.toHaveBeenCalled()
    expect(tuiTreeConsumeBranches).toHaveBeenCalledTimes(1)
    expect(nodeTreeUi().projectId).toBeNull()
  })

  it('does not steal the screen when the user moved to another project', async () => {
    setState([project('p-br1'), project('p-other')])
    state = { ...state, activeSessionId: 's-p-other' }
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({
      ok: true,
      pending: [{ branch: 'feature', baseSha: 'abc12345', nodeId: fork.nodeId, timeMs: 5 }],
      currentBranch: 'feature',
    })
    vi.mocked(tuiTreeConsumeBranches).mockResolvedValue({
      ok: true,
      forks: [fork],
      currentBranch: 'feature',
      live: false,
      liveSessions: [],
    })

    await consumeBranchForks('p-br1', { autoEnter: true })

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'select-session' }))
    expect(branchState('p-br1').message).toMatch(/feature/)
    expect(branchState('p-br1').count).toBe(1)
  })

  it('waits for a live run to end before entering', async () => {
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({
      ok: true,
      pending: [{ branch: 'feature', baseSha: 'abc12345', nodeId: fork.nodeId, timeMs: 5 }],
      currentBranch: 'feature',
    })
    vi.mocked(tuiTreeConsumeBranches).mockResolvedValue({
      ok: true,
      forks: [fork],
      currentBranch: 'feature',
      live: true,
      liveSessions: ['s-p-br1'],
    })
    state = { ...state, runsBySession: { 's-p-br1': { startedAt: 1, phase: '生成中' } as never } }

    const run = consumeBranchForks('p-br1', { autoEnter: true })
    await sleep(50)
    expect(branchState('p-br1').phase).toBe('waiting')
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'select-session' }))

    state = { ...state, runsBySession: {} }
    await run

    expect(dispatch).toHaveBeenCalledWith({ type: 'select-session', id: fork.sessionId })
    expect(branchState('p-br1').phase).toBe('idle')
  })
})

describe('noteTreeRunEnded', () => {
  it('consumes after the debounce only for tree projects', async () => {
    vi.mocked(tuiTreePendingBranches).mockResolvedValue({ ok: true, pending: [] })

    noteTreeRunEnded('s-p-br1')
    await sleep(400)

    expect(tuiTreePendingBranches).toHaveBeenCalledWith('/tmp/app')
  })

  it('ignores a run end in a plain local project', async () => {
    setState([{ ...project('p-br2'), kind: 'local' }])

    noteTreeRunEnded('s-p-br2')
    await sleep(400)

    expect(tuiTreePendingBranches).not.toHaveBeenCalled()
  })
})
