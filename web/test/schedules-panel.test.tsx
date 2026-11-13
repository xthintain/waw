// /loop 定时任务面板：列表渲染、取消、无会话空态。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SchedulesPanel } from '../src/components/chat/SchedulesPanel'

const { listSchedules, cancelSchedule } = vi.hoisted(() => ({
  listSchedules: vi.fn(),
  cancelSchedule: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  sessionsApi: { listSchedules, cancelSchedule },
  formatApiError: (err: unknown) => (err instanceof Error ? err.message : String(err)),
}))

const SESSION = 'sess-1'

beforeEach(() => {
  listSchedules.mockReset()
  cancelSchedule.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SchedulesPanel', () => {
  it('列出任务：任务文本、相对/绝对时间、重复间隔与 id', async () => {
    listSchedules.mockResolvedValue({
      schedules: [
        {
          id: 'job-sess-1-1',
          sessionId: SESSION,
          task: '检查 CI 状态',
          runAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          intervalMs: 30 * 60_000,
          createdAt: new Date().toISOString(),
        },
        {
          id: 'job-sess-1-2',
          sessionId: SESSION,
          task: '一次性提醒',
          runAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
          createdAt: new Date().toISOString(),
        },
      ],
    })
    render(<SchedulesPanel sessionId={SESSION} onClose={() => undefined} />)

    await waitFor(() => expect(screen.getByText('检查 CI 状态')).toBeTruthy())
    expect(listSchedules).toHaveBeenCalledWith(SESSION)
    expect(screen.getByText('下次 10 分钟后')).toBeTruthy()
    expect(screen.getByText('每 30 分钟')).toBeTruthy()
    expect(screen.getByText('一次性')).toBeTruthy()
    expect(screen.getByText('job-sess-1-1')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /取消定时任务/ })).toHaveLength(2)
  })

  it('取消后从列表移除', async () => {
    listSchedules.mockResolvedValue({
      schedules: [
        {
          id: 'job-a',
          sessionId: SESSION,
          task: '待取消任务',
          runAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          createdAt: new Date().toISOString(),
        },
      ],
    })
    cancelSchedule.mockResolvedValue({ ok: true })
    render(<SchedulesPanel sessionId={SESSION} onClose={() => undefined} />)

    const cancel = await screen.findByRole('button', { name: /取消定时任务：待取消任务/ })
    fireEvent.click(cancel)

    await waitFor(() => expect(screen.queryByText('待取消任务')).toBeNull())
    expect(cancelSchedule).toHaveBeenCalledWith(SESSION, 'job-a')
    expect(screen.getByText(/暂无定时任务/)).toBeTruthy()
  })

  it('未建立会话时不发请求，显示空态', async () => {
    render(<SchedulesPanel sessionId="new" onClose={() => undefined} />)
    expect(screen.getByText(/当前还没有会话/)).toBeTruthy()
    expect(listSchedules).not.toHaveBeenCalled()
  })
})
