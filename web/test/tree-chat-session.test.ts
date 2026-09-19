import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  createSession: vi.fn(),
  switchTo: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  workspacesApi: {
    createSession: (...args: unknown[]) => api.createSession(...args),
  },
}))

vi.mock('../src/services/tree-api', () => ({
  treeApi: {
    switchTo: (...args: unknown[]) => api.switchTo(...args),
  },
}))

describe('tree-chat-session per node', () => {
  beforeEach(async () => {
    sessionStorage.clear()
    api.createSession.mockReset()
    api.switchTo.mockReset()
    api.createSession
      .mockResolvedValueOnce({ id: 'sess-a' })
      .mockResolvedValueOnce({ id: 'sess-b' })
    api.switchTo.mockResolvedValue({ commitId: 'n1' })
    const { useUiStore } = await import('../src/stores/ui.store')
    useUiStore.setState({ activeSessionId: 's1' })
  })

  it('给不同节点分配不同会话，互不覆盖', async () => {
    const { bindTreeNodeConversation, readTreeSessionId } =
      await import('../src/lib/tree-chat-session')
    const a = await bindTreeNodeConversation({ workspaceId: 'w1', root: '/p', commitId: 'git:aaa' })
    const b = await bindTreeNodeConversation({
      workspaceId: 'w1',
      root: '/p',
      commitId: 'native-1',
    })
    expect(a).toBe('sess-a')
    expect(b).toBe('sess-b')
    expect(readTreeSessionId('w1', 'git:aaa')).toBe('sess-a')
    expect(readTreeSessionId('w1', 'native-1')).toBe('sess-b')
    expect(api.createSession).toHaveBeenCalledTimes(2)
  })
})
