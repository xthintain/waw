/**
 * The login clock is the part that is easy to get wrong: a poll that stops one
 * tick early leaves the user staring at a QR code that no longer updates, and
 * a flow that treats `slow_down` like a failure kills a login Baidu is still
 * willing to complete. These cases drive the timer with fake time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./tui-bridge', () => ({
  tuiFetchNetdiskStatus: vi.fn(),
  tuiNetdiskSaveCredentials: vi.fn(),
  tuiNetdiskAuthBegin: vi.fn(),
  tuiNetdiskAuthPoll: vi.fn(),
}))

import {
  tuiFetchNetdiskStatus,
  tuiNetdiskAuthBegin,
  tuiNetdiskAuthPoll,
  tuiNetdiskSaveCredentials,
} from './tui-bridge'
import {
  beginNetdiskLogin,
  cancelNetdiskLogin,
  getNetdiskState,
  refreshNetdisk,
  saveNetdiskCredentials,
} from './netdisk-store'
import type { TuiNetdiskStatus } from './tui-types'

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
