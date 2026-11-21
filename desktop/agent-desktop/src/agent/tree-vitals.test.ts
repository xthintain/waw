import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tuiFetchNetdiskStatus } from './tui-host-api'
import {
  noteTimelineChanged,
  refreshVitals,
  resetVitals,
  vitalsState,
  watchVitals,
} from './tree-vitals'
import type { TuiNetdiskStatus } from './tui-types'

vi.mock('./tui-host-api', () => ({ tuiFetchNetdiskStatus: vi.fn() }))

const fetchStatus = vi.mocked(tuiFetchNetdiskStatus)

function status(pending = 2): TuiNetdiskStatus {
  return {
    ok: true,
    available: true,
    hasApp: true,
    appSource: 'file',
    appKeyHint: '…abcd',
    secretKeyHint: '…efgh',
    token: { present: true, valid: true, expiresAt: '', source: 'file' },
    needsProject: false,
    sync: {
      appRoot: '/nd',
      userVisibleRoot: '/nd',
      remoteRoot: '/nd/repos/demo',
      tokenValid: true,
      expiresAt: '',
      hasApp: true,
      exception: false,
      reason: '',
      pending,
      project: { projectId: 'p1', name: 'demo', bound: true },
    },
  }
}

beforeEach(() => {
  resetVitals()
  fetchStatus.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('refreshVitals', () => {
  it('shares one request between concurrent callers', async () => {
    let release: (value: TuiNetdiskStatus) => void = () => {}
    fetchStatus.mockReturnValue(
      new Promise<TuiNetdiskStatus>((resolve) => {
        release = resolve
      }),
    )
    const first = refreshVitals('p1', '/work')
    const second = refreshVitals('p1', '/work')
    expect(fetchStatus).toHaveBeenCalledTimes(1)
    release(status())
    await Promise.all([first, second])
    expect(vitalsState('p1')?.status?.sync?.pending).toBe(2)
  })

  it('records unknown without calling the host when the project has no location', async () => {
    await refreshVitals('p1', '  ')
    expect(fetchStatus).not.toHaveBeenCalled()
    expect(vitalsState('p1')?.status).toBeNull()
  })

  it('keeps the queue peak until it drains', async () => {
    fetchStatus.mockResolvedValue(status(2))
    await refreshVitals('p1', '/work')
    expect(vitalsState('p1')?.batchTotal).toBe(2)

    fetchStatus.mockResolvedValue(status(1))
    await refreshVitals('p1', '/work')
    expect(vitalsState('p1')?.batchTotal).toBe(2)

    fetchStatus.mockResolvedValue(status(0))
    await refreshVitals('p1', '/work')
    expect(vitalsState('p1')?.batchTotal).toBe(0)
  })

  it('keeps the failure message instead of a status', async () => {
    fetchStatus.mockResolvedValue({
      ...status(),
      ok: false,
      message: '宿主未响应',
    })
    await refreshVitals('p1', '/work')
    expect(vitalsState('p1')?.error).toBe('宿主未响应')
  })
})

describe('watchVitals', () => {
  it('reads immediately and then every 12 seconds', async () => {
    vi.useFakeTimers()
    fetchStatus.mockResolvedValue(status())
    const stop = watchVitals('p1', '/work')
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchStatus).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(12_000)
    expect(fetchStatus).toHaveBeenCalledTimes(2)

    stop()
    await vi.advanceTimersByTimeAsync(24_000)
    expect(fetchStatus).toHaveBeenCalledTimes(2)
  })

  it('stops polling only when the last watcher leaves', async () => {
    vi.useFakeTimers()
    fetchStatus.mockResolvedValue(status())
    const first = watchVitals('p1', '/work')
    const second = watchVitals('p1', '/work')
    first()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    second()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fetchStatus).toHaveBeenCalledTimes(2)
  })

  it('skips a tick while the document is hidden', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('document', { hidden: true })
    fetchStatus.mockResolvedValue(status())
    const stop = watchVitals('p1', '/work')
    await vi.advanceTimersByTimeAsync(12_000)
    expect(fetchStatus).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe('noteTimelineChanged', () => {
  it('coalesces a burst into one refresh', async () => {
    vi.useFakeTimers()
    fetchStatus.mockResolvedValue(status())
    noteTimelineChanged('p1', '/work')
    noteTimelineChanged('p1', '/work')
    noteTimelineChanged('p1', '/work')
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchStatus).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a project without a location', async () => {
    vi.useFakeTimers()
    noteTimelineChanged('p1', '')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fetchStatus).not.toHaveBeenCalled()
  })
})
