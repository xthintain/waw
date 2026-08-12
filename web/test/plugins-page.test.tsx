import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

const hubApi = vi.hoisted(() => ({
  list: vi.fn(async () => [
    {
      id: 'hub:builtin',
      kind: 'plugin',
      name: '内置工具',
      config: { packageRef: '@waw/builtin-tools' },
      status: 'connected',
      toolCount: 2,
      tools: [
        { name: 'echo', description: 'echo', inputSchema: { type: 'object' } },
        { name: 'calculator', description: 'calc', inputSchema: { type: 'object' } },
      ],
      readonly: true,
      installedAt: '1970-01-01T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
    },
    {
      id: 'skill-1',
      kind: 'skill',
      name: 'demo-skill',
      description: '演示 skill',
      config: { path: '.cursor/skills/demo/SKILL.md', host: 'cursor' },
      status: 'installed',
      toolCount: 0,
      tools: [],
      readonly: false,
      installedAt: '2026-08-11T00:00:00.000Z',
      updatedAt: '2026-08-11T00:00:00.000Z',
    },
  ]),
  install: vi.fn(),
  resolveRef: vi.fn(),
  searchRef: vi.fn(async () => ({ query: '', hits: [] })),
  installRef: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  reload: vi.fn(async () => hubApi.list()),
  reloadOne: vi.fn(async (id: string) => {
    const list = await hubApi.list()
    return list.find((e: { id: string }) => e.id === id) ?? list[0]
  }),
}))

vi.mock('../src/services/api', () => ({
  pluginHubApi: hubApi,
  workflowsApi: {
    validate: vi.fn(),
    createRun: vi.fn(),
    getRun: vi.fn(),
    cancelRun: vi.fn(),
    listTemplates: vi.fn(async () => []),
    objectInfo: vi.fn(async () => ({
      InputText: {},
      Agent: {},
      Output: {},
    })),
  },
  workspaceApi: {
    listSessions: vi.fn(async () => []),
  },
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

describe('PluginManager', () => {
  it('展示 Hub 条目', async () => {
    const { PluginManager } = await import('../src/components/PluginManager')
    render(<PluginManager />)
    expect(screen.getByText('工具 Hub')).toBeTruthy()
    expect(screen.getByText(/插件管理（MCP/)).toBeTruthy()
    await waitFor(() => expect(screen.getByText('内置工具')).toBeTruthy())
    expect(screen.getByText('demo-skill')).toBeTruthy()
    expect(screen.getByText(/2 个工具/)).toBeTruthy()
    // 每个条目右侧都有重新加载
    expect(screen.getAllByRole('button', { name: '重新加载' }).length).toBeGreaterThanOrEqual(2)
  })

  it('点击条目重新加载调用 reloadOne', async () => {
    hubApi.reloadOne.mockClear()
    const { PluginManager } = await import('../src/components/PluginManager')
    render(<PluginManager />)
    await waitFor(() => expect(screen.getByText('demo-skill')).toBeTruthy())
    const buttons = screen.getAllByRole('button', { name: '重新加载' })
    // demo-skill 为第二条（非 builtin）
    fireEvent.click(buttons[1]!)
    await waitFor(() => expect(hubApi.reloadOne).toHaveBeenCalledWith('skill-1'))
  })

  it('Skill 筛选', async () => {
    const { PluginManager } = await import('../src/components/PluginManager')
    render(<PluginManager />)
    await waitFor(() => expect(screen.getByText('demo-skill')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Skill' }))
    expect(screen.getByText('demo-skill')).toBeTruthy()
    expect(screen.queryByText('内置工具')).toBeNull()
  })

  it('可切换到工作流运行分区', async () => {
    const { PluginManager } = await import('../src/components/PluginManager')
    render(<PluginManager />)
    fireEvent.click(screen.getByRole('button', { name: '工作流运行' }))
    expect(screen.getByRole('heading', { name: '工作流运行' })).toBeTruthy()
    expect(screen.getByText(/ComfyUI API 格式/)).toBeTruthy()
  })
})
