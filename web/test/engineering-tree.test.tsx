import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  apiPost: vi.fn(),
  workspacesList: vi.fn(),
  workspacesCreate: vi.fn(),
  workspacesCreateSession: vi.fn(),
  workspacesBrowse: vi.fn(),
}))

vi.mock('../src/services/api', () => ({
  apiPost: (...args: unknown[]) => api.apiPost(...args),
  workspacesApi: {
    list: (...args: unknown[]) => api.workspacesList(...args),
    create: (...args: unknown[]) => api.workspacesCreate(...args),
    createSession: (...args: unknown[]) => api.workspacesCreateSession(...args),
    browse: (...args: unknown[]) => api.workspacesBrowse(...args),
  },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('../src/components/engineering-tree/TreeConversationChat', () => ({
  TreeConversationChat: () => (
    <div data-testid="tree-chat" data-embedded="1">
      节点对话
    </div>
  ),
}))

vi.mock('../src/components/engineering-tree/CommitGraph', () => ({
  CommitGraph: ({
    nodes,
    selectedId,
    currentCheckoutId,
    onSelect,
  }: {
    nodes: Array<{ id: string; message: string }>
    selectedId: string | null
    currentCheckoutId: string | null
    onSelect: (id: string) => void
  }) => (
    <div
      data-testid="commit-graph"
      data-selected={selectedId ?? ''}
      data-checkout={currentCheckoutId ?? ''}
    >
      {nodes.map((n) => (
        <button key={n.id} type="button" onClick={() => onSelect(n.id)}>
          {n.message}
        </button>
      ))}
    </div>
  ),
}))

beforeEach(async () => {
  api.apiPost.mockReset()
  api.workspacesList.mockReset()
  api.workspacesCreate.mockReset()
  api.workspacesCreateSession.mockReset()
  api.workspacesBrowse.mockReset()
  api.workspacesCreateSession.mockResolvedValue({ id: 'tree-s1', title: '工程树对话' })
  api.workspacesBrowse.mockResolvedValue({
    ok: true,
    path: '/',
    parent: null,
    directories: [],
  })
  localStorage.clear()
  sessionStorage.clear()
  const { useEngineeringTreeStore } = await import('../src/stores/engineering-tree.store')
  useEngineeringTreeStore.setState({
    workspaceId: null,
    workspaceRoot: null,
    nodes: [],
    selectedNodeId: null,
    currentCheckoutId: null,
    archived: {},
    mode: 'snapshots',
    busy: false,
    error: null,
  })
  const { persistSessionId, useUiStore } = await import('../src/stores/ui.store')
  persistSessionId('s1')
  useUiStore.setState({ activeWorkspaceId: null, activeSessionId: 's1', view: 'trees' })
})

describe('EngineeringTreePage decorateNodes', () => {
  it('归一化 parentId 与时间标签', async () => {
    const { decorateNodes } = await import('../src/components/engineering-tree/EngineeringTreePage')
    const now = Date.now()
    const out = decorateNodes([
      { commitId: 'sha256:aaaa', branch: 'main', seq: 1, message: 'first', timeMs: now },
      {
        commitId: 'sha256:bbbb',
        parentId: 'sha256:aaaa',
        branch: 'main',
        seq: 2,
        message: 'second',
        timeMs: now - 120_000,
      },
    ])
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ id: 'sha256:aaaa', parentId: null, seq: 1, branch: 'main' })
    expect(out[1]?.parentId).toBe('sha256:aaaa')
    expect(out[0]?.timeLabel).toBe('刚刚')
    expect(out[1]?.timeLabel).toBe('2 分钟前')
  })
})

describe('treeApi HTTP', () => {
  it('list / snapshot / checkout / switch 走 /tree/*', async () => {
    const { treeApi } = await import('../src/services/tree-api')
    api.apiPost.mockResolvedValueOnce({
      nodes: [{ commitId: 'c1', branch: 'main', seq: 1, message: 'm', timeMs: 1 }],
    })
    const listed = await treeApi.list('/proj')
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/list',
      { root: '/proj' },
      expect.objectContaining({ requestId: expect.any(String) }),
    )
    expect(listed.nodes).toHaveLength(1)

    api.apiPost.mockResolvedValueOnce({
      commitId: 'c2',
      seq: 2,
      branch: 'main',
      message: 'n',
      forked: false,
    })
    await treeApi.snapshot('/proj', 'n', { sessionId: 's1', parentId: 'c1' })
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/snapshot',
      {
        root: '/proj',
        message: 'n',
        archive: undefined,
        sessionId: 's1',
        parentId: 'c1',
      },
      expect.objectContaining({ requestId: expect.any(String) }),
    )

    api.apiPost.mockResolvedValueOnce({ commitId: 'c2' })
    expect(await treeApi.currentCheckout('/proj')).toBe('c2')
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/checkout',
      { root: '/proj' },
      expect.objectContaining({ requestId: expect.any(String) }),
    )

    api.apiPost.mockResolvedValueOnce({ commitId: 'c1' })
    await treeApi.switchTo('/proj', 'c1', 's1')
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/switch',
      {
        root: '/proj',
        commitId: 'c1',
        sessionId: 's1',
      },
      expect.objectContaining({ requestId: expect.any(String) }),
    )

    api.apiPost.mockResolvedValueOnce({
      tokenValid: false,
      pending: 1,
      appRoot: '/apps/baiduyunStorage',
    })
    await treeApi.netdiskStatus('/proj')
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/netdisk/status',
      { root: '/proj' },
      expect.objectContaining({ requestId: expect.any(String) }),
    )
  })
})

describe('EngineeringTreePage project management', () => {
  function mockTreeApi(): void {
    api.apiPost.mockImplementation(async (path: string, body?: { root?: string }) => {
      if (path === '/tree/init')
        return {
          dir: `${body?.root}/.bdynd`,
          origin: 'agent_resume',
          imported: 1,
          backupOnce: true,
        }
      if (path === '/tree/status') return { branch: 'main', remoteRoot: 'sha256:remote' }
      if (path === '/tree/list') {
        return {
          nodes: [
            {
              commitId: `${body?.root}:c1`,
              branch: 'main',
              seq: 1,
              message: `first ${body?.root}`,
              timeMs: Date.now(),
            },
          ],
        }
      }
      if (path === '/tree/checkout') return { commitId: `${body?.root}:c1` }
      if (path === '/tree/netdisk/status')
        return { tokenValid: true, pending: 0, appRoot: '/apps/baiduyunStorage' }
      if (path === '/tree/netdisk/audit')
        return { commitId: (body as { commitId?: string })?.commitId, events: [] }
      throw new Error(`unexpected ${path}`)
    })
  }

  it('加载工作区项目并用下拉切换真实工程树根', async () => {
    mockTreeApi()
    api.workspacesList.mockResolvedValue([
      {
        id: 'wp1',
        userId: 'u',
        name: 'Alpha',
        primaryRoot: '/tmp/alpha',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
      {
        id: 'wp2',
        userId: 'u',
        name: 'Beta',
        primaryRoot: '/tmp/beta',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
    ])

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)

    const trigger = await screen.findByRole('button', { name: '切换工程树项目' })
    // 触发器先以空态渲染，项目列表是 workspacesList 的 promise 回来后才填上，
    // 所以这里必须等文本，不能 find 到按钮就同步断言。
    await waitFor(() => expect(trigger.textContent).toContain('Alpha'))
    await waitFor(() => expect(screen.getAllByText('first /tmp/alpha').length).toBeGreaterThan(0))

    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('option', { name: /Beta/ }))
    await waitFor(() => expect(trigger.textContent).toContain('Beta'))
    await waitFor(() => expect(screen.getAllByText('first /tmp/beta').length).toBeGreaterThan(0))
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/init',
      { root: '/tmp/beta' },
      expect.objectContaining({ requestId: expect.any(String) }),
    )
  })

  it('展示结构化网盘同步诊断而不依赖错误字符串解析', async () => {
    mockTreeApi()
    api.workspacesList.mockResolvedValue([
      {
        id: 'wp1',
        userId: 'u',
        name: 'Alpha',
        primaryRoot: '/tmp/alpha',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
    ])
    api.apiPost.mockImplementation(async (path: string, body?: { root?: string }) => {
      if (path === '/tree/init') return { dir: `${body?.root}/.bdynd` }
      if (path === '/tree/status') return { branch: 'main', remoteRoot: 'sha256:remote' }
      if (path === '/tree/list')
        return {
          nodes: [{ commitId: 'c1', branch: 'main', seq: 1, message: 'first', timeMs: Date.now() }],
        }
      if (path === '/tree/checkout') return { commitId: 'c1' }
      if (path === '/tree/netdisk/status')
        return {
          tokenValid: true,
          pending: 1,
          appRoot: '/apps/baiduyunStorage',
          userVisibleRoot: '/我的应用数据/baiduyunStorage',
          remoteRoot: '/apps/baiduyunStorage/nd/repos/alpha',
          waitMessage: 'permission denied',
          syncAttempt: 2,
          syncNextRetryMs: 123456789,
          syncCommitId: 'c1',
          syncDiagnostic: {
            stage: 'content_object_availability',
            provider: 'baidu',
            errorKind: 'errno',
            errorCode: '-9',
            httpStatus: 200,
            requestId: 'req-safe',
            message: 'permission denied',
          },
        }
      if (path === '/tree/netdisk/audit') return { commitId: 'c1', events: [] }
      throw new Error(`unexpected ${path}`)
    })

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    await screen.findByText('阶段：content_object_availability')
    expect(screen.getByText('服务：baidu')).toBeTruthy()
    expect(screen.getByText('错误：errno -9')).toBeTruthy()
    expect(screen.getByText('HTTP：200')).toBeTruthy()
    expect(screen.getByText('请求 ID：req-safe')).toBeTruthy()
    expect(screen.getByText('说明：permission denied')).toBeTruthy()
    expect(
      screen.getByText('凭据有效；上次同步未完成。可查看下方诊断后重试，期间本地快照不会丢失。'),
    ).toBeTruthy()
    expect(
      screen.queryByText(
        '请在工程树内登录百度网盘（使用项目已嵌入的应用 AK/SK）。凭据有效期 1 个月。',
      ),
    ).toBeNull()
    expect(screen.queryByRole('button', { name: '登录百度网盘' })).toBeNull()
    expect(screen.queryByPlaceholderText('粘贴百度网盘 access_token')).toBeNull()
    expect(screen.queryByRole('button', { name: '确认凭据并同步' })).toBeNull()
    expect(screen.getByRole('button', { name: '同步暂存快照' })).toBeTruthy()
  })

  it('点选节点只高亮；侧栏进入对话跳到节点对话页而不是工作区', async () => {
    mockTreeApi()
    api.workspacesList.mockResolvedValue([
      {
        id: 'wp1',
        userId: 'u',
        name: 'Alpha',
        primaryRoot: '/tmp/alpha',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
    ])
    api.apiPost.mockImplementation(
      async (path: string, body?: { root?: string; commitId?: string }) => {
        if (path === '/tree/init') return { dir: `${body?.root}/.bdynd` }
        if (path === '/tree/status') return { branch: 'main', remoteRoot: 'sha256:remote' }
        if (path === '/tree/list') {
          return {
            nodes: [
              { commitId: 'c1', branch: 'main', seq: 1, message: 'first', timeMs: Date.now() },
              {
                commitId: 'c2',
                parentId: 'c1',
                branch: 'main',
                seq: 2,
                message: 'second',
                timeMs: Date.now(),
              },
            ],
          }
        }
        if (path === '/tree/checkout') return { commitId: 'c2' }
        if (path === '/tree/netdisk/status')
          return { tokenValid: true, pending: 0, appRoot: '/apps/baiduyunStorage' }
        if (path === '/tree/netdisk/audit') {
          const commitId = (body as { commitId?: string })?.commitId
          if (commitId === 'c2') {
            return {
              commitId,
              events: [
                {
                  version: 1,
                  timeMs: Date.now(),
                  commitId,
                  stage: 'sync_publish',
                  outcome: 'done',
                },
              ],
            }
          }
          return { commitId, events: [] }
        }
        if (path === '/tree/switch') return { commitId: body?.commitId }
        throw new Error(`unexpected ${path}`)
      },
    )

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    const { useUiStore } = await import('../src/stores/ui.store')
    render(<EngineeringTreePage />)
    expect(useUiStore.getState().view).toBe('trees')
    fireEvent.click(await screen.findByRole('button', { name: /first/ }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '选择节点进入此对话' })).toBeTruthy(),
    )
    expect(api.apiPost.mock.calls.some((call) => call[0] === '/tree/switch')).toBe(false)
    expect(useUiStore.getState().view).toBe('trees')

    fireEvent.click(screen.getByRole('button', { name: '选择节点进入此对话' }))
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/tree/switch',
        { root: '/tmp/alpha', commitId: 'c1', sessionId: 'tree-s1' },
        expect.objectContaining({ requestId: expect.any(String) }),
      ),
    )
    await waitFor(() => expect(useUiStore.getState().view).toBe('treeChat'))
    expect(useUiStore.getState().activeSessionId).toBe('tree-s1')
    expect(useUiStore.getState().view).not.toBe('chat')
  })

  it('切换节点时只显示当前提交的同步审计', async () => {
    mockTreeApi()
    api.workspacesList.mockResolvedValue([
      {
        id: 'wp1',
        userId: 'u',
        name: 'Alpha',
        primaryRoot: '/tmp/alpha',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
    ])
    api.apiPost.mockImplementation(
      async (path: string, body?: { root?: string; commitId?: string }) => {
        if (path === '/tree/init') return { dir: `${body?.root}/.bdynd` }
        if (path === '/tree/status') return { branch: 'main', remoteRoot: 'sha256:remote' }
        if (path === '/tree/list') {
          return {
            nodes: [
              { commitId: 'c1', branch: 'main', seq: 1, message: 'first', timeMs: Date.now() },
              {
                commitId: 'c2',
                parentId: 'c1',
                branch: 'main',
                seq: 2,
                message: 'second',
                timeMs: Date.now(),
              },
            ],
          }
        }
        if (path === '/tree/checkout') return { commitId: 'c2' }
        if (path === '/tree/netdisk/status')
          return { tokenValid: true, pending: 0, appRoot: '/apps/baiduyunStorage' }
        if (path === '/tree/netdisk/audit') {
          if (body?.commitId === 'c2') {
            return {
              commitId: 'c2',
              events: [
                {
                  version: 1,
                  timeMs: Date.now(),
                  commitId: 'c2',
                  stage: 'sync_publish',
                  outcome: 'done',
                },
              ],
            }
          }
          return { commitId: body?.commitId, events: [] }
        }
        if (path === '/tree/switch') return { commitId: body?.commitId }
        throw new Error(`unexpected ${path}`)
      },
    )

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/tree/netdisk/audit',
        { root: '/tmp/alpha', commitId: 'c2' },
        expect.objectContaining({ requestId: expect.any(String) }),
      ),
    )
    fireEvent.click(await screen.findByRole('button', { name: /first/ }))
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/tree/netdisk/audit',
        { root: '/tmp/alpha', commitId: 'c1' },
        expect.objectContaining({ requestId: expect.any(String) }),
      ),
    )
    await waitFor(() => expect(screen.getByText('该节点尚无持久化同步审计记录。')).toBeTruthy())
  })

  it('创建树项目后关闭弹窗并加载新项目根', async () => {
    mockTreeApi()
    api.workspacesList
      .mockResolvedValueOnce([
        {
          id: 'wp1',
          userId: 'u',
          name: 'Alpha',
          primaryRoot: '/tmp/alpha',
          extraRoots: [],
          createdAt: 't',
          updatedAt: 't',
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'wp1',
          userId: 'u',
          name: 'Alpha',
          primaryRoot: '/tmp/alpha',
          extraRoots: [],
          createdAt: 't',
          updatedAt: 't',
        },
        {
          id: 'wp-new',
          userId: 'u',
          name: 'new-tree',
          primaryRoot: '/tmp/new-tree',
          extraRoots: [],
          createdAt: 't',
          updatedAt: 't',
        },
      ])
    api.workspacesCreate.mockResolvedValue({
      id: 'wp-new',
      userId: 'u',
      name: 'new-tree',
      primaryRoot: '/tmp/new-tree',
      extraRoots: [],
      createdAt: 't',
      updatedAt: 't',
    })

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    await screen.findByRole('button', { name: '切换工程树项目' })

    fireEvent.click(screen.getByRole('button', { name: '创建树' }))
    fireEvent.change(screen.getByPlaceholderText('/absolute/path/to/project'), {
      target: { value: '/tmp/new-tree' },
    })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))

    await waitFor(() =>
      expect(api.workspacesCreate).toHaveBeenCalledWith({
        name: 'new-tree',
        primaryRoot: '/tmp/new-tree',
        extraRoots: [],
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() =>
      expect(screen.getAllByText('first /tmp/new-tree').length).toBeGreaterThan(0),
    )
    expect(api.apiPost).toHaveBeenCalledWith(
      '/tree/init',
      { root: '/tmp/new-tree' },
      expect.objectContaining({ requestId: expect.any(String) }),
    )
  })

  it('打开已有目录时复用同路径项目且不重复创建', async () => {
    mockTreeApi()
    api.workspacesList.mockResolvedValue([
      {
        id: 'wp1',
        userId: 'u',
        name: 'Alpha',
        primaryRoot: '/tmp/alpha',
        extraRoots: [],
        createdAt: 't',
        updatedAt: 't',
      },
    ])
    api.workspacesBrowse.mockImplementation(async (path?: string) => {
      if (!path || path === '/') {
        return {
          ok: true,
          path: '/',
          parent: null,
          directories: [{ path: '/tmp', name: 'tmp' }],
        }
      }
      if (path === '/tmp') {
        return {
          ok: true,
          path: '/tmp',
          parent: '/',
          directories: [{ path: '/tmp/alpha', name: 'alpha' }],
        }
      }
      return { ok: true, path, parent: '/tmp', directories: [] }
    })

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    await screen.findByRole('button', { name: '打开项目' })
    fireEvent.click(screen.getAllByRole('button', { name: '打开项目' })[0]!)
    fireEvent.click(await screen.findByRole('button', { name: 'tmp' }))
    fireEvent.click(await screen.findByRole('button', { name: 'alpha' }))
    fireEvent.click(screen.getByRole('button', { name: '选择此目录' }))

    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/tree/init',
        { root: '/tmp/alpha' },
        expect.objectContaining({ requestId: expect.any(String) }),
      ),
    )
    expect(api.workspacesCreate).not.toHaveBeenCalled()
    expect(screen.queryByText('新建文件夹')).toBeNull()
  })

  it('打开未登记目录时创建工程树项目', async () => {
    mockTreeApi()
    const opened = {
      id: 'wp-open',
      userId: 'u',
      name: 'opened',
      primaryRoot: '/tmp/opened',
      extraRoots: [],
      createdAt: 't',
      updatedAt: 't',
    }
    api.workspacesList.mockImplementation(async () =>
      api.workspacesCreate.mock.calls.length > 0 ? [opened] : [],
    )
    api.workspacesCreate.mockResolvedValue(opened)
    api.workspacesBrowse.mockImplementation(async (path?: string) => {
      if (!path || path === '/') {
        return {
          ok: true,
          path: '/',
          parent: null,
          directories: [{ path: '/tmp', name: 'tmp' }],
        }
      }
      if (path === '/tmp') {
        return {
          ok: true,
          path: '/tmp',
          parent: '/',
          directories: [{ path: '/tmp/opened', name: 'opened' }],
        }
      }
      return { ok: true, path, parent: '/tmp', directories: [] }
    })

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    await screen.findByText(/还没有打开的工程树项目/)
    fireEvent.click(screen.getByRole('button', { name: '打开项目' }))
    await screen.findByRole('heading', { name: '打开工程树项目' })
    fireEvent.click(await screen.findByRole('button', { name: 'tmp' }))
    fireEvent.click(await screen.findByRole('button', { name: 'opened' }))
    fireEvent.click(await screen.findByRole('button', { name: '选择此目录' }))

    await waitFor(() =>
      expect(api.workspacesCreate).toHaveBeenCalledWith({
        name: 'opened',
        primaryRoot: '/tmp/opened',
        extraRoots: [],
      }),
    )
    await waitFor(() => expect(screen.getAllByText('first /tmp/opened').length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: '切换工程树项目' }).textContent).toContain('opened')
  })

  it('打开项目后直接切到该工程树，不被初始加载覆盖', async () => {
    let releaseAlpha: (() => void) | undefined
    const holdAlpha = new Promise<void>((resolve) => {
      releaseAlpha = resolve
    })
    let created = false
    const alpha = {
      id: 'wp1',
      userId: 'u',
      name: 'Alpha',
      primaryRoot: '/tmp/alpha',
      extraRoots: [],
      createdAt: 't',
      updatedAt: 't',
    }
    const opened = {
      id: 'wp-open',
      userId: 'u',
      name: 'opened',
      primaryRoot: '/tmp/opened',
      extraRoots: [],
      createdAt: 't',
      updatedAt: 't',
    }
    api.workspacesList.mockImplementation(async () => (created ? [alpha, opened] : [alpha]))
    api.workspacesCreate.mockImplementation(async () => {
      created = true
      return opened
    })
    api.apiPost.mockImplementation(async (path: string, body?: { root?: string }) => {
      if (path === '/tree/init') {
        if (body?.root === '/tmp/alpha') await holdAlpha
        return { dir: `${body?.root}/.bdynd`, origin: 'git_import', imported: 2, backupOnce: true }
      }
      if (path === '/tree/status') return { branch: 'main', remoteRoot: 'sha256:remote' }
      if (path === '/tree/list') {
        return {
          nodes: [
            {
              commitId: `${body?.root}:c1`,
              branch: 'main',
              seq: 1,
              message: `first ${body?.root}`,
              timeMs: Date.now(),
            },
          ],
        }
      }
      if (path === '/tree/checkout') return { commitId: `${body?.root}:c1` }
      if (path === '/tree/netdisk/status')
        return { tokenValid: true, pending: 0, appRoot: '/apps/baiduyunStorage' }
      if (path === '/tree/netdisk/audit')
        return { commitId: (body as { commitId?: string })?.commitId, events: [] }
      throw new Error(`unexpected ${path}`)
    })
    api.workspacesBrowse.mockImplementation(async (path?: string) => {
      if (!path || path === '/') {
        return { ok: true, path: '/', parent: null, directories: [{ path: '/tmp', name: 'tmp' }] }
      }
      if (path === '/tmp') {
        return {
          ok: true,
          path: '/tmp',
          parent: '/',
          directories: [{ path: '/tmp/opened', name: 'opened' }],
        }
      }
      return { ok: true, path, parent: '/tmp', directories: [] }
    })

    const { EngineeringTreePage } =
      await import('../src/components/engineering-tree/EngineeringTreePage')
    render(<EngineeringTreePage />)
    fireEvent.click(await screen.findByRole('button', { name: '打开项目' }))
    fireEvent.click(await screen.findByRole('button', { name: 'tmp' }))
    fireEvent.click(await screen.findByRole('button', { name: 'opened' }))
    fireEvent.click(screen.getByRole('button', { name: '选择此目录' }))

    await waitFor(() => expect(screen.getAllByText('first /tmp/opened').length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: '切换工程树项目' }).textContent).toContain('opened')
    releaseAlpha?.()
    await waitFor(() => expect(screen.queryByText('first /tmp/alpha')).toBeNull())
    expect(screen.getAllByText('first /tmp/opened').length).toBeGreaterThan(0)
  })
})

describe('TreeConversationPage', () => {
  it('是独立节点对话页，返回工程树而不是工作区', async () => {
    const { useEngineeringTreeStore } = await import('../src/stores/engineering-tree.store')
    useEngineeringTreeStore.setState({
      workspaceId: 'wp1',
      workspaceRoot: '/tmp/alpha',
      nodes: [
        {
          id: 'c1',
          parentId: null,
          branch: 'main',
          seq: 1,
          message: 'first',
          timeLabel: '刚刚',
          timeMs: Date.now(),
        },
      ],
      selectedNodeId: 'c1',
      currentCheckoutId: 'c1',
    })
    const { TreeConversationPage } =
      await import('../src/components/engineering-tree/TreeConversationPage')
    const { useUiStore } = await import('../src/stores/ui.store')
    useUiStore.setState({ view: 'treeChat', activeWorkspaceId: 'wp1', activeSessionId: 's1' })
    render(<TreeConversationPage />)
    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/tree/switch',
        { root: '/tmp/alpha', commitId: 'c1', sessionId: 'tree-s1' },
        expect.objectContaining({ requestId: expect.any(String) }),
      ),
    )
    expect((await screen.findByTestId('tree-chat')).getAttribute('data-embedded')).toBe('1')
    fireEvent.click(screen.getByRole('link', { name: '工程树' }))
    expect(useUiStore.getState().view).toBe('trees')
    expect(useUiStore.getState().activeSessionId).toBe('s1')
    expect(useUiStore.getState().view).not.toBe('chat')
  })
})
