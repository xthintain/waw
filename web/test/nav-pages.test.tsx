// 侧栏导航与历史会话操作。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listAgents: vi.fn(async () => [
    {
      id: 'default',
      userId: 'system',
      name: 'Default Agent',
      model: 'stub(gpt-4o-mini)',
      tools: ['echo'],
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ]),
  listSessions: vi.fn(async () => [
    {
      id: 's1',
      userId: 'u',
      title: '昨日会话',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
    },
  ]),
  createSession: vi.fn(async () => ({
    id: 's-new-1',
    userId: 'u',
    title: '新会话',
    createdAt: '2026-08-11T00:00:00.000Z',
    updatedAt: '2026-08-11T00:00:00.000Z',
  })),
  archiveSession: vi.fn(async (id: string) => ({
    id,
    userId: 'u',
    title: '昨日会话',
    createdAt: '2026-08-11T00:00:00.000Z',
    updatedAt: '2026-08-11T00:00:00.000Z',
    archived: true,
  })),
  unarchiveSession: vi.fn(async (id: string) => ({
    id,
    userId: 'u',
    title: '昨日会话',
    createdAt: '2026-08-11T00:00:00.000Z',
    updatedAt: '2026-08-11T00:00:00.000Z',
  })),
  deleteSession: vi.fn(async () => undefined),
  clearActiveSessions: vi.fn(async () => ({ deleted: ['s1'] })),
  listTools: vi.fn(async () => [
    { name: 'echo', description: 'echo', inputSchema: { type: 'object' }, source: 'builtin' },
  ]),
  listLlmPresets: vi.fn(async () => [
    {
      id: 'deepseek-chat',
      name: 'DeepSeek Chat',
      websiteUrl: 'https://platform.deepseek.com',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      wireFormat: 'openai_chat',
      authStrategy: 'bearer',
    },
  ]),
  llmHubSnapshot: vi.fn(async () => ({
    providers: [],
    models: [],
    activeModelId: null,
  })),
  installLlmFromPreset: vi.fn(async () => ({
    provider: {
      id: 'p1',
      name: 'DeepSeek Chat',
      baseUrl: 'https://api.deepseek.com/v1',
      wireFormat: 'openai_chat',
      authStrategy: 'bearer',
      temperature: 0.2,
      hasApiKey: true,
      apiKeyMasked: 'sk-1...cdef',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    model: {
      id: 'm1',
      providerId: 'p1',
      modelId: 'deepseek-chat',
      active: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  })),
  activateLlmModel: vi.fn(async () => ({})),
  removeLlmProvider: vi.fn(async () => undefined),
  addLlmModel: vi.fn(async () => ({})),
  removeLlmModel: vi.fn(async () => undefined),
  settingsGet: vi.fn(async () => ({
    workspaceRoot: '/tmp/ws',
    shell: { whitelist: [], blacklist: ['sudo *'], allowCustomCwd: false },
    updatedAt: '2026-08-12T00:00:00.000Z',
  })),
  settingsUpdate: vi.fn(
    async (body: {
      workspaceRoot?: string
      shell?: { whitelist?: string[]; blacklist?: string[]; allowCustomCwd?: boolean }
    }) => ({
      workspaceRoot: body.workspaceRoot ?? '/tmp/ws',
      shell: {
        whitelist: body.shell?.whitelist ?? [],
        blacklist: body.shell?.blacklist ?? ['sudo *'],
        allowCustomCwd: body.shell?.allowCustomCwd ?? false,
      },
      updatedAt: '2026-08-12T12:00:00.000Z',
    }),
  ),
}))

vi.mock('../src/services/api', () => ({
  workspaceApi: api,
  llmHubApi: {
    listPresets: api.listLlmPresets,
    snapshot: api.llmHubSnapshot,
    installFromPreset: api.installLlmFromPreset,
    activateModel: api.activateLlmModel,
    removeProvider: api.removeLlmProvider,
    addModel: api.addLlmModel,
    removeModel: api.removeLlmModel,
  },
  settingsApi: {
    get: api.settingsGet,
    update: api.settingsUpdate,
  },
  workspacesApi: {
    list: vi.fn(async () => []),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    createSession: vi.fn(async () => ({
      id: 's-ws-1',
      userId: 'u',
      title: '新会话',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
      workspaceId: 'wp1',
    })),
  },
  sessionsApi: {
    updateMeta: vi.fn(async () => ({
      id: 's-new-1',
      userId: 'u',
      title: '新会话',
      createdAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
    })),
  },
  workflowsApi: {
    listTemplates: vi.fn(async () => []),
    createTemplate: vi.fn(),
    removeTemplate: vi.fn(),
    launchTemplate: vi.fn(),
    listRuns: vi.fn(async () => []),
    getRunDetail: vi.fn(),
    getRun: vi.fn(),
    cancelRun: vi.fn(),
  },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  authApi: {},
  setAuthToken: vi.fn(),
  getAuthToken: vi.fn(() => 'T'),
}))

describe('AppLayout sidebar', () => {
  beforeEach(async () => {
    window.history.replaceState(null, '', '/')
    sessionStorage.clear()
    api.listSessions.mockClear()
    api.createSession.mockClear()
    const { useUiStore } = await import('../src/stores/ui.store')
    useUiStore.setState({
      view: 'chat',
      selectedAgentId: 'default',
      sessionSwitchNonce: 0,
      historyExpanded: true,
      archiveExpanded: false,
      sessionListNonce: 0,
      activeSessionId: null,
      sidebarCollapsed: false,
    })
  })

  it('侧栏展示工作区标签与历史/归档区；新建会话经工作区行图标', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    const { useUiStore } = await import('../src/stores/ui.store')
    render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )
    await waitFor(() => expect(screen.getByText('昨日会话')).toBeTruthy())
    // 右上角不再有独立「新增会话」图标按钮（新建经工作区行图标）
    expect(screen.queryByRole('button', { name: '新增会话' })).toBeNull()
    // 工作区区标签存在
    expect(screen.getByText('工作区')).toBeTruthy()
    expect(screen.getByRole('button', { name: /归档 \(/ })).toBeTruthy()
    // view 保持 chat
    expect(useUiStore.getState().view).toBe('chat')
    expect(api.createSession).not.toHaveBeenCalled()
  })

  it('折叠侧栏后保留展开按钮，并可恢复', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    const { useUiStore } = await import('../src/stores/ui.store')
    const { container } = render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )

    fireEvent.click(screen.getByRole('button', { name: '折叠侧栏' }))
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    expect(container.querySelector('.shell-root')?.getAttribute('data-sidebar-collapsed')).toBe(
      'true',
    )

    fireEvent.click(screen.getByRole('button', { name: '展开侧栏' }))
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
  })

  it('点击插件切换 view', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    const { useUiStore } = await import('../src/stores/ui.store')
    render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )
    fireEvent.click(screen.getByRole('link', { name: '工具' }))
    expect(useUiStore.getState().view).toBe('plugins')
  })

  it('侧栏含设置、不含旧入口', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )
    expect(screen.queryByRole('button', { name: '仪表盘' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull()
    expect(screen.queryByRole('button', { name: '插件' })).toBeNull()
    expect(screen.queryByRole('button', { name: '模型' })).toBeNull()
    expect(screen.getByRole('link', { name: '设置' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '工具' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '工作流' })).toBeTruthy()
    expect(screen.getByRole('link', { name: '工程树' })).toBeTruthy()
  })

  it('点击设置切换 view', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    const { useUiStore } = await import('../src/stores/ui.store')
    render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )
    fireEvent.click(screen.getByRole('link', { name: '设置' }))
    expect(useUiStore.getState().view).toBe('settings')
  })

  it('点击工程树进入独立 URL，不必经过聊天工作区', async () => {
    const { AppLayout } = await import('../src/layouts/AppLayout')
    const { useUiStore } = await import('../src/stores/ui.store')
    render(
      <AppLayout>
        <div>child</div>
      </AppLayout>,
    )
    fireEvent.click(screen.getByRole('link', { name: '工程树' }))
    expect(useUiStore.getState().view).toBe('trees')
    expect(window.location.pathname).toBe('/trees')
    expect(screen.getByRole('link', { name: '工程树' }).getAttribute('href')).toBe('/trees')
  })
})

describe('SettingsPage', () => {
  it('工作区分区可保存；模型分区仍可打开添加供应商', async () => {
    const { SettingsPage } = await import('../src/pages/SettingsPage')
    render(<SettingsPage />)
    await waitFor(() => expect(screen.getByDisplayValue('/tmp/ws')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))
    await waitFor(() => expect(api.settingsUpdate).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: '模型' }))
    fireEvent.click(screen.getByRole('button', { name: '添加供应商' }))
    await waitFor(() => expect(screen.getByText('DeepSeek Chat')).toBeTruthy())
  })
})

describe('WorkflowsPage', () => {
  it('父页展示模板/运行历史子导航', async () => {
    const { useUiStore } = await import('../src/stores/ui.store')
    useUiStore.setState({ view: 'workflows' })
    const { WorkflowsPage } = await import('../src/pages/WorkflowsPage')
    render(<WorkflowsPage />)
    expect(screen.getByRole('heading', { name: '工作流' })).toBeTruthy()
    expect(screen.getByText('保存与一键运行')).toBeTruthy()
    expect(screen.getByText('分节点进度与脚本')).toBeTruthy()
    await waitFor(() => expect(screen.getByText(/暂无已保存模板/)).toBeTruthy())
    expect(screen.getAllByRole('button', { name: '新建模板' }).length).toBeGreaterThan(0)
  })
})
