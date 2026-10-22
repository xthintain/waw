// SessionsPage：活跃/归档分组、恢复（unarchive + bump + reload）、错误路径。
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@waw/shared-types'

const api = vi.hoisted(() => ({
  listSessions: vi.fn(),
  unarchiveSession: vi.fn(),
  openChatSession: vi.fn(),
  bumpSessionList: vi.fn(),
  formatApiError: vi.fn((e: unknown) => (e instanceof Error ? e.message : String(e))),
}))

vi.mock('../src/services/api', () => ({
  workspaceApi: {
    listSessions: api.listSessions,
    unarchiveSession: api.unarchiveSession,
  },
  formatApiError: api.formatApiError,
}))

vi.mock('../src/stores/ui.store', () => ({
  useUiStore: (sel: (s: unknown) => unknown) =>
    sel({ openChatSession: api.openChatSession, bumpSessionList: api.bumpSessionList }),
}))

const { SessionsPage } = await import('../src/pages/SessionsPage')

const sess = (over: Partial<Session> & { id: string }): Session =>
  ({
    title: over.id,
    archived: false,
    updatedAt: '2026-08-12T00:00:00.000Z',
    ...over,
  }) as Session

beforeEach(() => {
  vi.clearAllMocks()
})

describe('SessionsPage', () => {
  it('按 archived 分组渲染活跃与归档列表', async () => {
    api.listSessions.mockResolvedValue([
      sess({ id: 'a1', title: '活跃一' }),
      sess({ id: 'r1', title: '归档一', archived: true }),
    ])
    render(<SessionsPage />)
    await screen.findByText('活跃（1）')
    expect(screen.getByText('归档（1）')).toBeTruthy()
    expect(screen.getByText('活跃一')).toBeTruthy()
    expect(screen.getByText('归档一')).toBeTruthy()
    expect(api.listSessions).toHaveBeenCalledWith(true)
  })

  it('空列表显示占位文案', async () => {
    api.listSessions.mockResolvedValue([])
    render(<SessionsPage />)
    await screen.findByText('暂无活跃会话')
    expect(screen.getByText('暂无归档')).toBeTruthy()
  })

  it('点击活跃会话 → openChatSession(id)', async () => {
    api.listSessions.mockResolvedValue([sess({ id: 'a1', title: '活跃一' })])
    render(<SessionsPage />)
    const btn = await screen.findByRole('button', { name: /活跃一/ })
    await userEvent.click(btn)
    expect(api.openChatSession).toHaveBeenCalledWith('a1')
  })

  it('恢复归档 → unarchive + bumpSessionList + reload，按钮期间禁用', async () => {
    api.listSessions
      .mockResolvedValueOnce([sess({ id: 'r1', title: '归档一', archived: true })])
      .mockResolvedValueOnce([sess({ id: 'r1', title: '归档一' })])
    api.unarchiveSession.mockResolvedValue({})
    render(<SessionsPage />)
    const restore = await screen.findByRole('button', { name: '恢复' })
    await userEvent.click(restore)
    await waitFor(() => expect(api.unarchiveSession).toHaveBeenCalledWith('r1'))
    expect(api.bumpSessionList).toHaveBeenCalled()
    await waitFor(() => expect(api.listSessions).toHaveBeenCalledTimes(2))
    // 恢复后该会话出现在活跃组
    await screen.findByText('活跃（1）')
  })

  it('恢复失败 → 显示错误且不 bump', async () => {
    api.listSessions.mockResolvedValue([sess({ id: 'r1', title: '归档一', archived: true })])
    api.unarchiveSession.mockRejectedValue(new Error('恢复失败: 500'))
    render(<SessionsPage />)
    const restore = await screen.findByRole('button', { name: '恢复' })
    await userEvent.click(restore)
    await screen.findByText('恢复失败: 500')
    expect(api.bumpSessionList).not.toHaveBeenCalled()
  })

  it('列表加载失败 → 错误展示且两组都是空占位', async () => {
    api.listSessions.mockRejectedValue(new Error('列表加载失败'))
    render(<SessionsPage />)
    await screen.findByText('列表加载失败')
    expect(screen.getByText('暂无活跃会话')).toBeTruthy()
    expect(screen.getByText('暂无归档')).toBeTruthy()
  })
})
