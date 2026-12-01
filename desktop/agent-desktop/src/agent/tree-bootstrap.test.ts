/**
 * The automatic mount, its failure policy and its retry triggers.
 *
 * The cases worth pinning are the ones the user asked for by name: opening a
 * plain local project must leave it plain, an explicit conversion turns it into
 * `tree`, a failed stage opens a repair conversation instead of an error, the
 * retry runs when that repair ends, and the whole thing stops after two
 * attempts. "Busy" is the other half: a running turn must not be raced, and the
 * retry waits for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./tui-host-api', () => ({
  tuiTreeBootstrap: vi.fn(),
  tuiTreeRepair: vi.fn(),
  tuiUpsertProject: vi.fn(),
  tuiFetchNetdiskStatus: vi.fn(),
  tuiNetdiskProjects: vi.fn(),
}))

vi.mock('./netdisk-store', () => ({ bindProject: vi.fn() }))
vi.mock('./tree-store', () => ({ loadTree: vi.fn() }))

import { emptySession } from '../fixtures'
import { initialState } from '../store/state'
import type { AppState, Project, Session } from '../types'
import {
  tuiFetchNetdiskStatus,
  tuiNetdiskProjects,
  tuiTreeBootstrap,
  tuiTreeRepair,
  tuiUpsertProject,
} from './tui-host-api'
import { loadTree } from './tree-store'
import {
  bootstrapProject,
  bootstrapState,
  configureTreeBootstrap,
  noteBootstrapRunEnded,
} from './tree-bootstrap'

function project(id: string, over: Partial<Project> = {}): Project {
  return {
    id,
    name: 'app',
    kind: 'local',
    location: '/tmp/app',
    pinned: false,
    archived: false,
    createdAt: 1,
    ...over,
  }
}

function session(id: string, projectId: string): Session {
  return { ...emptySession(projectId, 'chat', id), bodyLoaded: true }
}

let state: AppState
let dispatch: ReturnType<typeof vi.fn>

function setState(next: {
  projects: Project[]
  sessions?: Session[]
  runs?: Record<string, unknown>
}): void {
  state = {
    ...initialState(),
    projects: next.projects,
    sessions: next.sessions ?? next.projects.map((item) => session(`s-${item.id}`, item.id)),
    activeSessionId: next.sessions?.[0]?.id ?? `s-${next.projects[0]?.id ?? 'none'}`,
    runsBySession: (next.runs ?? {}) as AppState['runsBySession'],
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  state = initialState()
  dispatch = vi.fn()
  configureTreeBootstrap({ dispatch, getState: () => state })
  vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue({ ok: false } as never)
  vi.mocked(tuiNetdiskProjects).mockResolvedValue({ ok: false, available: true, repos: [] })
  vi.mocked(tuiUpsertProject).mockResolvedValue({ ok: true } as never)
  vi.mocked(tuiTreeRepair).mockResolvedValue({
    ok: true,
    sessionId: 'repair-session',
    started: true,
  })
})

afterEach(() => {
  configureTreeBootstrap(null)
  vi.clearAllMocks()
})

describe('bootstrapProject', () => {
  it('never mounts a plain local project just because it was opened', async () => {
    setState({ projects: [project('p-open')] })

    const out = await bootstrapProject(project('p-open'), 'open')

    expect(out.phase).toBe('idle')
    expect(out.blockedReason).toBe('not-tree')
    expect(tuiTreeBootstrap).not.toHaveBeenCalled()
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'project-kind' }))
  })

  it('marks a local project as a tree on the explicit conversion', async () => {
    setState({ projects: [project('p-b1')] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({
      ok: true,
      root: '/tmp/app',
      firstSnapshot: true,
      nodeId: 'node-1',
      sessionId: 'init-session',
      nodeCount: 1,
    })

    const out = await bootstrapProject(project('p-b1'), 'convert')

    expect(out.phase).toBe('ready')
    expect(out.firstSnapshot).toBe(true)
    expect(dispatch).toHaveBeenCalledWith({ type: 'project-kind', id: 'p-b1', kind: 'tree' })
    expect(tuiUpsertProject).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p-b1', kind: 'tree' }),
    )
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'attach-session',
        session: expect.objectContaining({ id: 'init-session', projectId: 'p-b1' }),
      }),
    )
    expect(loadTree).toHaveBeenCalledWith('p-b1', '/tmp/app', { force: true })
  })

  it('does not rewrite the kind of a project that is already a tree', async () => {
    setState({ projects: [project('p-b2', { kind: 'tree' })] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({ ok: true, root: '/tmp/app', nodeCount: 3 })

    await bootstrapProject(project('p-b2', { kind: 'tree' }), 'open')

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'project-kind' }))
    expect(tuiUpsertProject).not.toHaveBeenCalled()
  })

  it('leaves a busy project alone and refuses an automatic retry for a minute', async () => {
    setState({ projects: [project('p-b3')] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({
      ok: true,
      skipped: 'busy',
      root: '/tmp/app',
    } as never)

    const first = await bootstrapProject(project('p-b3'), 'convert')
    expect(first.phase).toBe('idle')
    expect(first.note).toMatch(/任务在运行/)

    const second = await bootstrapProject(project('p-b3'), 'convert')
    expect(second.blockedReason).toBe('cooldown')
    expect(tuiTreeBootstrap).toHaveBeenCalledTimes(1)
  })

  it('reports a missing bdy-core build as degraded, without a repair run', async () => {
    setState({ projects: [project('p-b4')] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({
      ok: false,
      available: false,
      message: 'bdy-core 未构建',
    } as never)

    const out = await bootstrapProject(project('p-b4'), 'convert')

    expect(out.phase).toBe('degraded')
    expect(out.available).toBe(false)
    expect(out.note).toMatch(/bdy-core/)
    expect(tuiTreeRepair).not.toHaveBeenCalled()
  })

  it('hands a failed stage to the repair run and retries when it ends', async () => {
    setState({ projects: [project('p-b5')] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({
      ok: false,
      stage: 'snapshot',
      message: '快照失败',
    } as never)

    const first = await bootstrapProject(project('p-b5'), 'convert')
    expect(first.phase).toBe('repairing')
    expect(first.attempts).toBe(1)
    expect(tuiTreeRepair).toHaveBeenCalledWith({
      location: '/tmp/app',
      projectId: 'p-b5',
      stage: 'snapshot',
      message: '快照失败',
    })
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'attach-session',
        session: expect.objectContaining({ id: 'repair-session' }),
      }),
    )

    // The repair run ends: bootstrap runs again, fails again, repairs again.
    vi.mocked(tuiTreeRepair).mockResolvedValue({
      ok: true,
      sessionId: 'repair-session-2',
      started: true,
    })
    noteBootstrapRunEnded('repair-session')
    await sleep(600)
    expect(tuiTreeBootstrap).toHaveBeenCalledTimes(2)
    const second = bootstrapState('p-b5')
    expect(second.phase).toBe('repairing')
    expect(second.attempts).toBe(2)

    // Two attempts used: the next failure stops and says so.
    noteBootstrapRunEnded('repair-session-2')
    await sleep(600)
    expect(tuiTreeBootstrap).toHaveBeenCalledTimes(3)
    const third = bootstrapState('p-b5')
    expect(third.phase).toBe('degraded')
    expect(third.note).toMatch(/自动修复未完成/)
  })

  it('does not repair a refused path: there is nothing in the project to fix', async () => {
    setState({ projects: [project('p-b6')] })
    vi.mocked(tuiTreeBootstrap).mockResolvedValue({
      ok: false,
      stage: 'resolve',
      message: '不能用主目录做项目时间线',
    } as never)

    const out = await bootstrapProject(project('p-b6'), 'convert')
    expect(out.phase).toBe('degraded')
    expect(out.note).toMatch(/主目录/)
    expect(tuiTreeRepair).not.toHaveBeenCalled()
  })
})
