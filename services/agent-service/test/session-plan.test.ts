import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import { SessionPlanService } from '../src/business/plans/session-plan.service'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'

describe('SessionPlanService', () => {
  let dir: string
  let prevPath: string | undefined
  let prevRoot: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-plan-'))
    prevPath = process.env.WORKSPACE_SETTINGS_PATH
    prevRoot = process.env.WORKSPACE_ROOT
    process.env.WORKSPACE_SETTINGS_PATH = join(dir, 'workspace-settings.json')
    process.env.WORKSPACE_ROOT = dir
  })

  afterEach(() => {
    if (prevPath === undefined) delete process.env.WORKSPACE_SETTINGS_PATH
    else process.env.WORKSPACE_SETTINGS_PATH = prevPath
    if (prevRoot === undefined) delete process.env.WORKSPACE_ROOT
    else process.env.WORKSPACE_ROOT = prevRoot
    rmSync(dir, { recursive: true, force: true })
  })

  it('create 写入 plan.md / todos.json / meta.json 并缓存索引', async () => {
    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    const plans = new SessionPlanService(memory, workspace)

    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: '搭建内部仪表盘',
      kind: 'project',
      title: '仪表盘',
    })

    expect(plan.status).toBe('active')
    expect(plan.todos.length).toBeGreaterThan(0)
    expect(plan.todos.every((t) => t.mustComplete)).toBe(true)
    expect(plan.todos[0]?.scaffoldStep).toBe('gather-requirements')
    expect(plan.todos[0]?.status).toBe('in_progress')
    expect(plan.todos.slice(1).every((t) => t.status === 'pending')).toBe(true)

    const abs = join(dir, plan.planDir)
    expect(existsSync(join(abs, 'plan.md'))).toBe(true)
    expect(existsSync(join(abs, 'todos.json'))).toBe(true)
    expect(existsSync(join(abs, 'meta.json'))).toBe(true)

    const todosOnDisk = JSON.parse(readFileSync(join(abs, 'todos.json'), 'utf8')) as unknown[]
    expect(todosOnDisk).toHaveLength(plan.todos.length)
    expect(memory.getPlan('s1', 'u1')?.id).toBe(plan.id)

    const summary = plans.summaryForModel(plan)
    const dumped = JSON.stringify(summary)
    expect(dumped).not.toMatch(/"todos"\s*:/)
    expect(summary.plan).toMatchObject({
      kind: 'project',
      title: '仪表盘',
      mustCompleteProgress: `0/${plan.todos.length}`,
      currentTodo: { id: plan.todos[0]!.id, scaffoldStep: 'gather-requirements' },
    })
    // 摘要不含后续项全文 dump
    expect(dumped).not.toContain(plan.todos[1]!.title)
  })

  it('updateTodo 只改单条状态', async () => {
    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    const plans = new SessionPlanService(memory, workspace)
    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: '修登录',
      kind: 'problem',
    })
    const next = plans.updateTodo('s1', 'u1', plan.todos[0]!.id, 'completed')
    expect(next?.todos[0]?.status).toBe('completed')
    expect(next?.todos[1]?.status).toBe('in_progress')
    const disk = JSON.parse(readFileSync(join(dir, plan.planDir, 'todos.json'), 'utf8')) as {
      id: string
      status: string
    }[]
    expect(disk.find((t) => t.id === plan.todos[0]!.id)?.status).toBe('completed')
  })

  it('editTodo / deleteTodo / clear', async () => {
    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    const plans = new SessionPlanService(memory, workspace)
    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: '功能',
      kind: 'feature',
    })
    const edited = plans.editTodo('s1', 'u1', plan.todos[0]!.id, { title: '新标题' })
    expect(edited?.todos[0]?.title).toBe('新标题')
    const afterDel = plans.deleteTodo('s1', 'u1', plan.todos[1]!.id)
    expect(afterDel?.todos.some((t) => t.id === plan.todos[1]!.id)).toBe(false)
    plans.clear('s1', 'u1')
    expect(plans.get('s1', 'u1')).toBeNull()
  })
})
