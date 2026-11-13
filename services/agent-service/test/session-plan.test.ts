import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    // 会话文件是与 TUI 共用的权威副本。
    const canonical = join(dir, '.waw', 'plans', 's1.json')
    expect(existsSync(canonical)).toBe(true)
    expect(JSON.parse(readFileSync(canonical, 'utf8'))).toMatchObject({
      id: plan.id,
      weight: 'standard',
    })

    const todosOnDisk = JSON.parse(readFileSync(join(abs, 'todos.json'), 'utf8')) as unknown[]
    expect(todosOnDisk).toHaveLength(plan.todos.length)
    expect(memory.getPlan('s1', 'u1')?.id).toBe(plan.id)

    const summary = plans.summaryForModel(plan)
    const dumped = JSON.stringify(summary)
    expect(dumped).not.toMatch(/"todos"\s*:/)
    expect(summary.plan).toMatchObject({
      kind: 'project',
      weight: 'standard',
      title: '仪表盘',
      mustCompleteProgress: `0/${plan.todos.length}`,
      currentTodo: { id: plan.todos[0]!.id, scaffoldStep: 'gather-requirements' },
    })
    // Same field set as the TUI: the chain is chosen by the prompt router, so
    // kind+weight must not pretend to derive a playbook here either.
    expect(summary.plan).not.toHaveProperty('playbook')
    // 摘要不含后续项全文 dump
    expect(dumped).not.toContain(plan.todos[1]!.title)
  })

  it('weight 选模板规模：quick 三步', async () => {
    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    const plans = new SessionPlanService(memory, workspace)

    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: '改一处文案',
      kind: 'feature',
      weight: 'quick',
    })

    expect(plan.weight).toBe('quick')
    expect(plan.todos.map((t) => t.scaffoldStep)).toEqual(['frame', 'change', 'verify'])
    expect(plan.todos[0]?.status).toBe('in_progress')
  })

  it('旧指针布局可读，并补写会话文件', async () => {
    const planDir = join(dir, '.waw', 'plans', 'old1')
    mkdirSync(planDir, { recursive: true })
    writeFileSync(
      join(planDir, 'meta.json'),
      JSON.stringify({
        id: 'old1',
        sessionId: 's1',
        kind: 'feature',
        title: '旧计划',
        objective: '旧计划',
        status: 'active',
        createdAt: 't',
        updatedAt: 't',
      }),
    )
    writeFileSync(
      join(planDir, 'todos.json'),
      JSON.stringify([
        {
          id: 't1',
          order: 1,
          title: '第一步',
          mustComplete: true,
          status: 'in_progress',
          scaffoldStep: 'clarify-scope',
          detailAnchor: '1-第一步',
        },
      ]),
    )
    mkdirSync(join(dir, '.waw', 'plans', 'sessions'), { recursive: true })
    writeFileSync(
      join(dir, '.waw', 'plans', 'sessions', 's1.json'),
      JSON.stringify({ activePlanId: 'old1' }),
    )

    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    const plans = new SessionPlanService(memory, workspace)

    expect(plans.get('s1', 'u1')?.id).toBe('old1')
    expect(existsSync(join(dir, '.waw', 'plans', 's1.json'))).toBe(true)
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
