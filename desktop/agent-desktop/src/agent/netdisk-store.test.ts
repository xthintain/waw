/**
 * The login clock is the part that is easy to get wrong: a poll that stops one
 * tick early leaves the user staring at a QR code that no longer updates, and
 * a flow that treats `slow_down` like a failure kills a login Baidu is still
 * willing to complete. These cases drive the timer with fake time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./tui-host-api', () => ({
  tuiFetchNetdiskStatus: vi.fn(),
  tuiNetdiskSaveCredentials: vi.fn(),
  tuiNetdiskAuthBegin: vi.fn(),
  tuiNetdiskAuthPoll: vi.fn(),
  tuiNetdiskProjects: vi.fn(),
  tuiNetdiskBind: vi.fn(),
  tuiNetdiskPull: vi.fn(),
  tuiNetdiskSync: vi.fn(),
  tuiNetdiskVerify: vi.fn(),
}))

// The timeline reload is a separate store; a pull/bind must ask it to refresh.
vi.mock('./tree-store', () => ({ loadTree: vi.fn() }))

import {
  tuiFetchNetdiskStatus,
  tuiNetdiskAuthBegin,
  tuiNetdiskAuthPoll,
  tuiNetdiskBind,
  tuiNetdiskProjects,
  tuiNetdiskPull,
  tuiNetdiskSaveCredentials,
  tuiNetdiskSync,
  tuiNetdiskVerify,
} from './tui-host-api'
import {
  beginNetdiskLogin,
  bindProject,
  cancelNetdiskLogin,
  getNetdiskState,
  loadProjects,
  pullFromRemote,
  refreshNetdisk,
  saveNetdiskCredentials,
  syncNow,
  verifyRemote,
} from './netdisk-store'
import { loadTree } from './tree-store'
import type {
  TuiNetdiskStatus,
  TuiPullReport,
  TuiRemoteProject,
  TuiVerifyReport,
} from './tui-types'

const status = (over: Partial<TuiNetdiskStatus> = {}): TuiNetdiskStatus => ({
  ok: true,
  available: true,
  hasApp: true,
  appSource: 'file',
  appKeyHint: '••••1234',
  secretKeyHint: '••••5678',
  token: { present: false, valid: false, expiresAt: '', source: 'none' },
  needsProject: true,
  ...over,
})

const begin = {
  ok: true,
  deviceCode: 'device-1',
  userCode: 'ABCD',
  verificationUrl: 'https://openapi.baidu.com/device',
  qrcodeUrl: 'https://openapi.baidu.com/qr.png',
  expiresIn: 300,
  interval: 5,
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.mocked(tuiFetchNetdiskStatus).mockReset().mockResolvedValue(status())
  vi.mocked(tuiNetdiskAuthBegin).mockReset().mockResolvedValue(begin)
  vi.mocked(tuiNetdiskAuthPoll).mockReset()
  vi.mocked(tuiNetdiskSaveCredentials).mockReset()
  vi.mocked(tuiNetdiskProjects)
    .mockReset()
    .mockResolvedValue({ ok: true, available: true, repos: [] })
  vi.mocked(tuiNetdiskBind).mockReset()
  vi.mocked(tuiNetdiskPull).mockReset()
  vi.mocked(tuiNetdiskSync).mockReset()
  vi.mocked(tuiNetdiskVerify).mockReset()
  vi.mocked(loadTree).mockReset().mockResolvedValue(undefined)
  // Reset the module's remembered project, which otherwise leaks between tests.
  await refreshNetdisk('')
})

afterEach(() => {
  cancelNetdiskLogin()
  vi.useRealTimers()
})

describe('netdisk login', () => {
  it('polls on the interval and completes', async () => {
    vi.mocked(tuiNetdiskAuthPoll)
      .mockResolvedValueOnce({ ok: true, state: 'pending' })
      .mockResolvedValueOnce({
        ok: true,
        state: 'done',
        flush: { synced: 2, pending: 0, remoteRoot: '/apps/x', state: 'synced' },
      })

    await beginNetdiskLogin('/tmp/project')
    expect(getNetdiskState().pollState).toBe('waiting')
    expect(getNetdiskState().device?.userCode).toBe('ABCD')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(1)
    expect(getNetdiskState().message).toContain('等待手机端确认')

    await vi.advanceTimersByTimeAsync(5_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(2)
    const done = getNetdiskState()
    expect(done.pollState).toBe('done')
    expect(done.device).toBeNull()
    expect(done.message).toContain('已同步 2 个快照')
    // The completed login refreshes the account state for the panel.
    expect(tuiFetchNetdiskStatus).toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(20_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(2)
  })

  it('widens the interval on slow_down instead of failing', async () => {
    vi.mocked(tuiNetdiskAuthPoll)
      .mockResolvedValueOnce({ ok: true, state: 'slow_down' })
      .mockResolvedValueOnce({ ok: true, state: 'pending' })

    await beginNetdiskLogin('/tmp/project')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getNetdiskState().device?.intervalMs).toBe(10_000)

    // Not at the old cadence any more…
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(2)
    expect(getNetdiskState().pollState).toBe('waiting')
  })

  it('stops on expired and denied', async () => {
    vi.mocked(tuiNetdiskAuthPoll).mockResolvedValueOnce({ ok: true, state: 'expired' })
    await beginNetdiskLogin('/tmp/project')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getNetdiskState().pollState).toBe('expired')
    expect(getNetdiskState().device).toBeNull()

    vi.mocked(tuiNetdiskAuthPoll).mockResolvedValueOnce({ ok: true, state: 'denied' })
    await beginNetdiskLogin('/tmp/project')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getNetdiskState().pollState).toBe('denied')
    expect(getNetdiskState().message).toContain('取消')
  })

  it('surfaces a real failure and stops polling', async () => {
    vi.mocked(tuiNetdiskAuthPoll).mockResolvedValueOnce({
      ok: false,
      message: 'oauth http status 502',
    })
    await beginNetdiskLogin('/tmp/project')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(getNetdiskState().device).toBeNull()
    expect(getNetdiskState().error).toContain('502')

    await vi.advanceTimersByTimeAsync(20_000)
    expect(tuiNetdiskAuthPoll).toHaveBeenCalledTimes(1)
  })

  it('stops when the code outlives its own expiry', async () => {
    vi.mocked(tuiNetdiskAuthBegin).mockResolvedValue({ ...begin, expiresIn: 3 })
    await beginNetdiskLogin('/tmp/project')
    // The first tick lands after the deadline: no request is made.
    await vi.advanceTimersByTimeAsync(5_000)
    expect(tuiNetdiskAuthPoll).not.toHaveBeenCalled()
    expect(getNetdiskState().pollState).toBe('expired')
  })

  it('cancel stops the clock and forgets the code', async () => {
    vi.mocked(tuiNetdiskAuthPoll).mockResolvedValue({ ok: true, state: 'pending' })
    await beginNetdiskLogin('/tmp/project')
    cancelNetdiskLogin()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(tuiNetdiskAuthPoll).not.toHaveBeenCalled()
    expect(getNetdiskState().device).toBeNull()
    expect(getNetdiskState().pollState).toBe('idle')
  })

  it('keeps the credentials when saving fails', async () => {
    vi.mocked(tuiNetdiskSaveCredentials).mockResolvedValue({
      ...status(),
      ok: false,
      message: 'AppKey 与 SecretKey 都要填写',
    })
    const ok = await saveNetdiskCredentials('', '')
    expect(ok).toBe(false)
    expect(getNetdiskState().error).toContain('都要填写')
    expect(getNetdiskState().saving).toBe(false)
  })

  it('applies masked status and refreshes after a save', async () => {
    vi.mocked(tuiNetdiskSaveCredentials).mockResolvedValue(
      status({ hasApp: true, appKeyHint: '••••efgh' }),
    )
    // The refresh that follows the save is authoritative too.
    vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue(status({ appKeyHint: '••••efgh' }))
    const ok = await saveNetdiskCredentials('app-abcdefgh', 'secret-abcdefgh')
    expect(ok).toBe(true)
    expect(getNetdiskState().status?.appKeyHint).toBe('••••efgh')
    expect(getNetdiskState().message).toBe('凭据已保存')
    expect(tuiFetchNetdiskStatus).toHaveBeenLastCalledWith('')
  })

  it('refresh reports a failed status read', async () => {
    vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue({
      ...status(),
      ok: false,
      message: '宿主未连接',
    })
    await refreshNetdisk('/tmp/project')
    expect(getNetdiskState().loading).toBe(false)
    expect(getNetdiskState().error).toBe('宿主未连接')
  })
})

describe('netdisk project sync', () => {
  const remoteProject: TuiRemoteProject = {
    remoteRoot: '/apps/baiduyunStorage/nd/repos/demo',
    dirName: 'demo',
    name: '演示项目',
    projectId: 'pid-demo-1234',
    hasProjectFile: true,
    branches: [
      {
        ref: 'main',
        branch: 'main',
        tip: 'sha256:n1',
        updatedAtMs: 1_700_000_000_000,
        nodeCount: 2,
      },
    ],
    bound: false,
  }

  const bindReply = {
    ok: true,
    projectId: 'pid-demo-1234',
    name: '演示项目',
    remoteRoot: remoteProject.remoteRoot,
    created: false,
    adopted: false,
    branches: remoteProject.branches,
  }

  const pullReport: TuiPullReport = {
    ok: true,
    remoteRoot: remoteProject.remoteRoot,
    branches: [
      { ref: 'main', branch: 'main', action: 'fast_forward', importedNodes: 3 },
      { ref: 'git/feature', branch: 'feature', action: 'up_to_date', importedNodes: 0 },
    ],
    nodesImported: 3,
    blocksDownloaded: 3,
    warnings: [],
  }

  const syncStatus = (pending: number): TuiNetdiskStatus => ({
    ...status({ needsProject: false }),
    sync: {
      appRoot: '/apps/baiduyunStorage',
      userVisibleRoot: '/我的应用数据/baiduyunStorage',
      remoteRoot: remoteProject.remoteRoot,
      tokenValid: true,
      expiresAt: '',
      hasApp: true,
      exception: false,
      reason: pending > 0 ? 'pending_flush' : '',
      pending,
      project: { projectId: 'pid-demo-1234', name: '演示项目', bound: true },
    },
  })

  it('keeps the queue peak as the progress denominator', async () => {
    vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue(syncStatus(2))
    await refreshNetdisk('/tmp/project')
    expect(getNetdiskState().batchTotal).toBe(2)

    vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue(syncStatus(1))
    await refreshNetdisk('/tmp/project', { silent: true })
    expect(getNetdiskState().batchTotal).toBe(2)
    expect(getNetdiskState().loading).toBe(false)

    vi.mocked(tuiFetchNetdiskStatus).mockResolvedValue(syncStatus(0))
    await refreshNetdisk('/tmp/project', { silent: true })
    expect(getNetdiskState().batchTotal).toBe(0)
  })

  it('lists remote projects for the picker', async () => {
    vi.mocked(tuiNetdiskProjects).mockResolvedValue({
      ok: true,
      available: true,
      repos: [remoteProject],
    })
    await loadProjects('/tmp/project')
    expect(tuiNetdiskProjects).toHaveBeenCalledWith('/tmp/project')
    expect(getNetdiskState().remoteProjects).toHaveLength(1)
    expect(getNetdiskState().projectsLoading).toBe(false)
    expect(getNetdiskState().bindError).toBeNull()
  })

  it('keeps a failed remote listing visible', async () => {
    vi.mocked(tuiNetdiskProjects).mockResolvedValue({
      ok: false,
      available: true,
      repos: [],
      message: '还没登录百度网盘',
    })
    await loadProjects('/tmp/project')
    expect(getNetdiskState().remoteProjects).toEqual([])
    expect(getNetdiskState().bindError).toBe('还没登录百度网盘')
  })

  it('binds, then refreshes status, remote list and the timeline', async () => {
    vi.mocked(tuiNetdiskBind).mockResolvedValue(bindReply)
    const ok = await bindProject({
      location: '/tmp/project',
      treeProjectId: 'proj-1',
      projectId: 'pid-demo-1234',
    })
    expect(ok).toBe(true)
    expect(tuiNetdiskBind).toHaveBeenCalledWith({
      location: '/tmp/project',
      projectId: 'pid-demo-1234',
    })
    expect(getNetdiskState().busy).toBeNull()
    expect(getNetdiskState().message).toContain('演示项目')
    expect(tuiFetchNetdiskStatus).toHaveBeenLastCalledWith('/tmp/project')
    expect(tuiNetdiskProjects).toHaveBeenCalledWith('/tmp/project')
    expect(loadTree).toHaveBeenCalledWith('proj-1', '/tmp/project')
  })

  it('binds a legacy remote by its directory', async () => {
    vi.mocked(tuiNetdiskBind).mockResolvedValue({ ...bindReply, adopted: true })
    await bindProject({
      location: '/tmp/project',
      remoteRoot: remoteProject.remoteRoot,
      name: 'demo',
    })
    expect(tuiNetdiskBind).toHaveBeenCalledWith({
      location: '/tmp/project',
      remoteRoot: remoteProject.remoteRoot,
      name: 'demo',
    })
  })

  it('shows a refused binding without touching the project', async () => {
    vi.mocked(tuiNetdiskBind).mockResolvedValue({
      ...bindReply,
      ok: false,
      message: '远端目录已被项目「别的项目」占用',
    })
    const ok = await bindProject({ location: '/tmp/project', treeProjectId: 'proj-1' })
    expect(ok).toBe(false)
    expect(getNetdiskState().busy).toBeNull()
    expect(getNetdiskState().bindError).toContain('占用')
    expect(loadTree).not.toHaveBeenCalled()
  })

  it('pulls, then refreshes status and timeline', async () => {
    vi.mocked(tuiNetdiskPull).mockResolvedValue(pullReport)
    await pullFromRemote({ location: '/tmp/project', treeProjectId: 'proj-1' })
    expect(getNetdiskState().busy).toBeNull()
    expect(getNetdiskState().pullReport?.nodesImported).toBe(3)
    expect(getNetdiskState().message).toContain('3 个快照')
    expect(tuiFetchNetdiskStatus).toHaveBeenLastCalledWith('/tmp/project')
    expect(loadTree).toHaveBeenCalledWith('proj-1', '/tmp/project')
  })

  it('says so when everything was already pulled', async () => {
    vi.mocked(tuiNetdiskPull).mockResolvedValue({
      ...pullReport,
      branches: [{ ref: 'main', branch: 'main', action: 'up_to_date', importedNodes: 0 }],
      nodesImported: 0,
      blocksDownloaded: 0,
    })
    await pullFromRemote({ location: '/tmp/project' })
    expect(getNetdiskState().message).toContain('已是最新')
  })

  it('names the kept branch when a pull diverged', async () => {
    vi.mocked(tuiNetdiskPull).mockResolvedValue({
      ...pullReport,
      branches: [
        {
          ref: 'main',
          branch: 'main',
          action: 'diverged',
          importedNodes: 2,
          keptAs: 'pull/main-abcd1234',
        },
      ],
      nodesImported: 2,
    })
    await pullFromRemote({ location: '/tmp/project' })
    expect(getNetdiskState().pullReport?.branches[0].keptAs).toBe('pull/main-abcd1234')
    expect(getNetdiskState().message).toContain('分叉')
  })

  it('reports a refused pull and keeps the timeline as it was', async () => {
    vi.mocked(tuiNetdiskPull).mockResolvedValue({
      ...pullReport,
      ok: false,
      message: '本地项目还没有绑定远端项目，请先在设置里选择',
    })
    await pullFromRemote({ location: '/tmp/project', treeProjectId: 'proj-1' })
    expect(getNetdiskState().error).toContain('绑定')
    expect(getNetdiskState().pullReport).toBeNull()
    expect(loadTree).not.toHaveBeenCalled()
  })

  it('flushes now and reports what is left behind', async () => {
    vi.mocked(tuiNetdiskSync).mockResolvedValue({
      ok: true,
      synced: 2,
      pending: 1,
      remoteRoot: remoteProject.remoteRoot,
      state: 'pending',
    })
    await syncNow({ location: '/tmp/project', treeProjectId: 'proj-1' })
    expect(getNetdiskState().message).toBe('已上传 2 个快照，还有 1 个待重试')
    expect(tuiFetchNetdiskStatus).toHaveBeenLastCalledWith('/tmp/project')
    expect(loadTree).toHaveBeenCalledWith('proj-1', '/tmp/project')
  })

  it('verifies without touching the timeline', async () => {
    const report: TuiVerifyReport = {
      ok: true,
      bound: true,
      remoteRoot: remoteProject.remoteRoot,
      branches: [{ ref: 'main', state: 'synced' }],
      synced: 1,
      ahead: 2,
      behind: 0,
      diverged: 0,
      localOnly: 1,
      remoteOnly: 0,
      pending: 1,
    }
    vi.mocked(tuiNetdiskVerify).mockResolvedValue(report)
    await verifyRemote({ location: '/tmp/project', treeProjectId: 'proj-1' })
    expect(getNetdiskState().verifyReport?.ahead).toBe(2)
    expect(loadTree).not.toHaveBeenCalled()
  })

  it('reports a failed verify', async () => {
    vi.mocked(tuiNetdiskVerify).mockResolvedValue({
      ok: false,
      bound: false,
      remoteRoot: '',
      branches: [],
      synced: 0,
      ahead: 0,
      behind: 0,
      diverged: 0,
      localOnly: 0,
      remoteOnly: 0,
      pending: 0,
      message: '还没登录百度网盘',
    })
    await verifyRemote({ location: '/tmp/project' })
    expect(getNetdiskState().error).toBe('还没登录百度网盘')
    expect(getNetdiskState().verifyReport).toBeNull()
  })

  it('drops a previous project report when the project changes', async () => {
    vi.mocked(tuiNetdiskPull).mockResolvedValue(pullReport)
    await pullFromRemote({ location: '/tmp/a' })
    expect(getNetdiskState().pullReport).not.toBeNull()
    await refreshNetdisk('/tmp/b')
    expect(getNetdiskState().pullReport).toBeNull()
    expect(getNetdiskState().verifyReport).toBeNull()
  })
})
