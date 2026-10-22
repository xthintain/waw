// 工程树会话：park/unpark、per-workspace 缓存、bindTreeNodeConversation 幂等。
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  createSession: vi.fn(),
  switchTo: vi.fn(),
  bindActiveSession: vi.fn(),
  getState: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  workspacesApi: { createSession: api.createSession },
}))
vi.mock('../src/services/tree-api', () => ({
  treeApi: { switchTo: api.switchTo },
}))
vi.mock('../src/stores/ui.store', () => ({
  useUiStore: { getState: api.getState },
}))

const {
  bindTreeNodeConversation,
  ensureTreeSessionId,
  parkWorkspaceChatSession,
  persistTreeSessionId,
  readTreeSessionId,
  unparkWorkspaceChatSession,
} = await import('../src/lib/tree-chat-session')

let activeSessionId = ''

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
  activeSessionId = ''
  api.getState.mockImplementation(() => ({
    activeSessionId,
    bindActiveSession: api.bindActiveSession,
  }))
  api.bindActiveSession.mockImplementation((sid: string) => {
    activeSessionId = sid
  })
})

describe('park/unpark', () => {
  it('park 优先 sessionStorage 的 waw.sessionId，其次 store.activeSessionId', () => {
    sessionStorage.setItem('waw.sessionId', 's-from-storage')
    parkWorkspaceChatSession()
    expect(sessionStorage.getItem('waw.parkedWorkspaceSessionId')).toBe('s-from-storage')
    // 已 park → 不覆盖
    sessionStorage.setItem('waw.sessionId', 'other')
    parkWorkspaceChatSession()
    expect(sessionStorage.getItem('waw.parkedWorkspaceSessionId')).toBe('s-from-storage')
    sessionStorage.removeItem('waw.parkedWorkspaceSessionId')
    // 覆盖「sessionStorage 优先、store 兜底」的后半段：没有 waw.sessionId 时才看 store
    sessionStorage.removeItem('waw.sessionId')

    api.getState.mockReturnValue({
      activeSessionId: 's-from-store',
      bindActiveSession: api.bindActiveSession,
    })
    parkWorkspaceChatSession()
    expect(sessionStorage.getItem('waw.parkedWorkspaceSessionId')).toBe('s-from-store')
  })

  it('unpark 消费已 park 的会话并清 key；未 park 回落 waw.sessionId', () => {
    sessionStorage.setItem('waw.parkedWorkspaceSessionId', 'parked-1')
    sessionStorage.setItem('waw.sessionId', 'current-1')
    expect(unparkWorkspaceChatSession()).toBe('parked-1')
    expect(sessionStorage.getItem('waw.parkedWorkspaceSessionId')).toBeNull()
    // 已消费 → 回落 current
    expect(unparkWorkspaceChatSession()).toBe('current-1')
    // 空串 park → null
    sessionStorage.setItem('waw.parkedWorkspaceSessionId', '')
    expect(unparkWorkspaceChatSession()).toBeNull()
  })
})

describe('per-workspace tree session', () => {
  it('read/persist 按 workspaceId 隔离；无 workspaceId → null', () => {
    expect(readTreeSessionId(null)).toBeNull()
    expect(readTreeSessionId('')).toBeNull()
    persistTreeSessionId('w1', 'ts-1')
    persistTreeSessionId('w2', 'ts-2')
    expect(readTreeSessionId('w1')).toBe('ts-1')
    expect(readTreeSessionId('w2')).toBe('ts-2')
    expect(readTreeSessionId('w3')).toBeNull()
  })

  it('ensure：已有不创建；没有则 createSession + 落缓存', async () => {
    api.createSession.mockResolvedValue({ id: 'created-1' })
    expect(await ensureTreeSessionId('w1')).toBe('created-1')
    expect(api.createSession).toHaveBeenCalledWith('w1', '工程树对话')
    // 二次调用命中缓存
    expect(await ensureTreeSessionId('w1')).toBe('created-1')
    expect(api.createSession).toHaveBeenCalledTimes(1)
  })
})

describe('bindTreeNodeConversation', () => {
  it('switchTo + 绑定；同 key 且已绑定时不重复 switchTo', async () => {
    api.createSession.mockResolvedValue({ id: 'ts' })
    api.switchTo.mockResolvedValue(undefined)
    const first = await bindTreeNodeConversation({ workspaceId: 'w1', root: '/r', commitId: 'c1' })
    expect(first).toBe('ts')
    expect(api.switchTo).toHaveBeenCalledWith('/r', 'c1', 'ts')
    expect(api.bindActiveSession).toHaveBeenCalledWith('ts')

    const second = await bindTreeNodeConversation({ workspaceId: 'w1', root: '/r', commitId: 'c1' })
    expect(second).toBe('ts')
    expect(api.switchTo).toHaveBeenCalledTimes(1)
  })

  it('commitId 变化 → 重新 switchTo', async () => {
    api.createSession.mockResolvedValue({ id: 'ts' })
    api.switchTo.mockResolvedValue(undefined)
    await bindTreeNodeConversation({ workspaceId: 'w1', root: '/r', commitId: 'c1' })
    await bindTreeNodeConversation({ workspaceId: 'w1', root: '/r', commitId: 'c2' })
    expect(api.switchTo).toHaveBeenCalledTimes(2)
  })
})

describe('per-node sessions', () => {
  it('给不同节点分配不同会话，互不覆盖', async () => {
    api.createSession
      .mockResolvedValueOnce({ id: 'sess-a' })
      .mockResolvedValueOnce({ id: 'sess-b' })
    api.switchTo.mockResolvedValue({ commitId: 'n1' })

    const a = await bindTreeNodeConversation({
      workspaceId: 'w1',
      root: '/p',
      commitId: 'git:aaa',
    })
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
