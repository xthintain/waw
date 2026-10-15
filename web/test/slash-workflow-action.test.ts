// executeWorkflowSlash：全分支（open/list/status/run/stop/save + 错误路径），mock services/api 与 run store。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkflowRunSummary, WorkflowTemplate } from '@waw/shared-types'

const api = vi.hoisted(() => ({
  listTemplates: vi.fn(),
  getRun: vi.fn(),
  createRun: vi.fn(),
  cancelRun: vi.fn(),
  createTemplate: vi.fn(),
}))

const runStore = vi.hoisted(() => {
  const state = { activeBySession: {} as Record<string, string>, setActiveRunId: vi.fn() }
  return state
})

vi.mock('../src/services/api', () => ({
  workflowsApi: api,
  formatApiError: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('../src/stores/workflow-run.store', () => ({
  useWorkflowRunStore: { getState: () => runStore },
}))

const { executeWorkflowSlash, workflowSlashErrorMessage } =
  await import('../src/lib/slash/workflow-action')

const run = (over: Partial<WorkflowRunSummary> = {}): WorkflowRunSummary => ({
  id: 'run-1',
  sessionId: 's1',
  status: 'running',
  sandboxMode: 'cgroup',
  createdAt: '2026-08-12T00:00:00.000Z',
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  runStore.activeBySession = {}
})

describe('open / list / status', () => {
  it('open → notice + 打开工作流面板', async () => {
    const r = await executeWorkflowSlash({ action: 'open' }, { sessionId: 's1' })
    expect(r).toEqual({ notice: '已打开工作流页', openPanel: 'workflows' })
    expect(api.listTemplates).not.toHaveBeenCalled()
  })

  it('list 空列表 → 提示 save 用法', async () => {
    api.listTemplates.mockResolvedValue([])
    const r = await executeWorkflowSlash({ action: 'list' }, { sessionId: null })
    expect(r.notice).toContain('暂无已保存模板')
    expect(r.notice).toContain('/workflow save')
  })

  it('list 有模板 → 数量 + 名称（id 截断 8 位）', async () => {
    api.listTemplates.mockResolvedValue([
      { id: 'abcdef123456', name: '每日巡检' },
      { id: 'x', name: '周报' },
    ] satisfies Partial<WorkflowTemplate>[])
    const r = await executeWorkflowSlash({ action: 'list' }, { sessionId: null })
    expect(r.notice).toContain('工作流模板（2）')
    expect(r.notice).toContain('- 每日巡检 (abcdef12…)')
  })

  it('status：无 runId 且会话无活跃 Run → 用法提示，不调接口', async () => {
    const r = await executeWorkflowSlash({ action: 'status' }, { sessionId: 's1' })
    expect(r.notice).toContain('当前会话无活跃 Run')
    expect(api.getRun).not.toHaveBeenCalled()
  })

  it('status：显式 runId 优先并格式化状态行（含进度/错误）', async () => {
    api.getRun.mockResolvedValue(
      run({ id: 'r7', status: 'failed', progress: { done: 1, total: 3 }, error: 'node 超时' }),
    )
    const r = await executeWorkflowSlash({ action: 'status', runId: ' r7 ' }, { sessionId: 's1' })
    expect(api.getRun).toHaveBeenCalledWith('r7')
    expect(r.notice).toContain('run r7')
    expect(r.notice).toContain('状态：failed · 1/3 · sandbox=cgroup')
    expect(r.notice).toContain('错误：node 超时')
  })

  it('status：runId 缺省时回退会话活跃 Run', async () => {
    runStore.activeBySession = { s1: 'run-active' }
    api.getRun.mockResolvedValue(run({ id: 'run-active', status: 'completed' }))
    const r = await executeWorkflowSlash({ action: 'status' }, { sessionId: 's1' })
    expect(api.getRun).toHaveBeenCalledWith('run-active')
    expect(r.notice).toContain('run run-active')
  })
})

describe('run', () => {
  it('无会话 / 空目标 → 抛错', async () => {
    await expect(
      executeWorkflowSlash({ action: 'run', target: 'x' }, { sessionId: '  ' }),
    ).rejects.toThrow('无当前会话')
    await expect(
      executeWorkflowSlash({ action: 'run', target: ' ' }, { sessionId: 's1' }),
    ).rejects.toThrow('用法: /workflow run')
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('按模板名提交：查列表 → createRun → 绑定会话活跃 Run', async () => {
    api.listTemplates.mockResolvedValue([
      { id: 't1', name: '每日巡检', prompt: { nodes: [], edges: [] } },
    ])
    api.createRun.mockResolvedValue(run({ id: 'r-new', status: 'queued' }))
    const r = await executeWorkflowSlash({ action: 'run', target: '每日巡检' }, { sessionId: 's1' })
    expect(api.createRun).toHaveBeenCalledWith({
      sessionId: 's1',
      prompt: { nodes: [], edges: [] },
    })
    expect(runStore.setActiveRunId).toHaveBeenCalledWith('s1', 'r-new')
    expect(r.notice).toContain('已提交并绑定当前会话')
    expect(r.notice).toContain('状态：queued')
  })

  it('模板不存在 → 抛错并提示 list', async () => {
    api.listTemplates.mockResolvedValue([])
    await expect(
      executeWorkflowSlash({ action: 'run', target: 'nope' }, { sessionId: 's1' }),
    ).rejects.toThrow('未找到模板「nope」')
    expect(api.createRun).not.toHaveBeenCalled()
  })

  it('目标是 JSON 对象 → 直接作为 prompt，不查模板', async () => {
    api.createRun.mockResolvedValue(run({ id: 'r-json' }))
    await executeWorkflowSlash({ action: 'run', target: '{"nodes":[]}' }, { sessionId: 's1' })
    expect(api.listTemplates).not.toHaveBeenCalled()
    expect(api.createRun).toHaveBeenCalledWith({ sessionId: 's1', prompt: { nodes: [] } })
  })

  it('目标是 JSON 数组 → 按字面量当作数组（非 { 开头）会走模板查找并报未找到', async () => {
    // 现状：run 仅在 target.startsWith('{') 时按 JSON 解析；数组目标退化为模板名匹配。
    api.listTemplates.mockResolvedValue([])
    await expect(
      executeWorkflowSlash({ action: 'run', target: '[1,2]' }, { sessionId: 's1' }),
    ).rejects.toThrow('未找到模板「[1,2]」')
  })
})

describe('stop', () => {
  it('无活跃 Run → 抛用法错误', async () => {
    await expect(executeWorkflowSlash({ action: 'stop' }, { sessionId: 's1' })).rejects.toThrow(
      '无活跃 Run',
    )
    expect(api.cancelRun).not.toHaveBeenCalled()
  })

  it('显式 runId → cancelRun 并返回已请求取消', async () => {
    api.cancelRun.mockResolvedValue(run({ id: 'r9', status: 'cancelled' }))
    const r = await executeWorkflowSlash({ action: 'stop', runId: 'r9' }, { sessionId: 's1' })
    expect(api.cancelRun).toHaveBeenCalledWith('r9')
    expect(r.notice).toContain('已请求取消')
    expect(r.notice).toContain('run r9')
  })

  it('runId 缺省回退会话活跃 Run', async () => {
    runStore.activeBySession = { s1: 'run-active' }
    api.cancelRun.mockResolvedValue(run({ id: 'run-active', status: 'cancelled' }))
    await executeWorkflowSlash({ action: 'stop' }, { sessionId: 's1' })
    expect(api.cancelRun).toHaveBeenCalledWith('run-active')
  })
})

describe('save', () => {
  it('带 promptJson → createTemplate 并回显名称与 id', async () => {
    api.createTemplate.mockResolvedValue({ id: 'tpl-1', name: '每日巡检' })
    const r = await executeWorkflowSlash(
      { action: 'save', name: '每日巡检', description: 'd', promptJson: '{"nodes":[]}' },
      { sessionId: 's1' },
    )
    expect(api.createTemplate).toHaveBeenCalledWith({
      name: '每日巡检',
      description: 'd',
      prompt: { nodes: [] },
    })
    expect(r.notice).toBe('已保存模板「每日巡检」(tpl-1)')
  })

  it('promptJson 非对象 → 抛错', async () => {
    await expect(
      executeWorkflowSlash(
        { action: 'save', name: 'x', description: '', promptJson: '[]' },
        { sessionId: null },
      ),
    ).rejects.toThrow('prompt 必须是 JSON 对象')
    expect(api.createTemplate).not.toHaveBeenCalled()
  })

  it('无 promptJson → 引导 + 打开工作流页', async () => {
    const r = await executeWorkflowSlash(
      { action: 'save', name: '每日巡检', description: '' },
      { sessionId: null },
    )
    expect(r.openPanel).toBe('workflows')
    expect(r.notice).toContain('请在工作流页粘贴 prompt JSON')
    expect(api.createTemplate).not.toHaveBeenCalled()
  })
})

describe('workflowSlashErrorMessage', () => {
  it('Error → message；对象 → 字符串兜底', () => {
    expect(workflowSlashErrorMessage(new Error('炸了'))).toBe('炸了')
    expect(workflowSlashErrorMessage({ code: 'E1' })).toBe('[object Object]')
  })
})
