/**
 * 阶段列：每条 todo 都知道自己需要哪本书。
 *
 * 两个容易在改模板时被破坏的性质：每个模板行都带 stage，且每个阶段都有随包书。
 * 前者通过真实的 plan 服务断言（模板漏写 stage 会在这里失败），后者对着
 * `services/agent-service/skills/` 目录断言。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SessionPlanKind } from '@waw/shared-types'
import { InMemoryConversationMemory } from '../src/business/conversation-memory'
import {
  buildPlanContinuationPrompt,
  SessionPlanService,
} from '../src/business/plans/session-plan.service'
import {
  STAGE_BY_SCAFFOLD,
  STAGE_SKILL_IDS,
  stageOfTodo,
  stageSkillId,
} from '../src/business/plans/plan-stages'
import { WorkspaceSettingsService } from '../src/business/settings/workspace-settings.service'
import { readSkillBook, resetSkillBooksDirCache } from '../src/business/prompts/skill-books'

const KINDS: SessionPlanKind[] = ['project', 'feature', 'problem']

describe('plan stages', () => {
  let dir: string
  let prevPath: string | undefined
  let prevRoot: string | undefined

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'waw-plan-stage-'))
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

  async function setup(): Promise<SessionPlanService> {
    const memory = new InMemoryConversationMemory()
    const workspace = new WorkspaceSettingsService()
    await workspace.update({ workspaceRoot: dir })
    return new SessionPlanService(memory, workspace)
  }

  it('每条模板 todo 都带 stage，且与 scaffold 映射表一致', async () => {
    const plans = await setup()
    for (const kind of KINDS) {
      const plan = plans.create({ sessionId: `s-${kind}`, userId: 'u1', objective: 'x', kind })
      expect(plan.todos.length).toBe(6)
      for (const todo of plan.todos) {
        expect(todo.stage, `${kind}/${todo.scaffoldStep}`).toBeDefined()
        expect(STAGE_BY_SCAFFOLD[todo.scaffoldStep]).toBe(todo.stage)
      }
    }
  })

  it('首个 currentTodo 处于 locate，摘要给出对应技能书', async () => {
    const plans = await setup()
    const plan = plans.create({ sessionId: 's1', userId: 'u1', objective: 'x' })
    const summary = plans.summaryForModel(plan) as {
      plan: { currentTodo: { stage?: string; skill?: string; scaffoldStep: string } }
    }
    expect(summary.plan.currentTodo.stage).toBe('locate')
    expect(summary.plan.currentTodo.skill).toBe('waw-stage-locate')
    // 未指定 kind 时 objective 推断为 feature，首项是 clarify-scope。
    expect(summary.plan.currentTodo.scaffoldStep).toBe('clarify-scope')
  })

  it('关闭最后一个 locate todo 时即刻指向 implement 的书', async () => {
    const plans = await setup()
    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: 'x',
      kind: 'feature',
    })
    const locate = plan.todos.filter((t) => t.stage === 'locate').map((t) => t.id)
    expect(locate).toHaveLength(3)

    let next = plan
    for (const id of locate) {
      next = plans.updateTodo('s1', 'u1', id, 'completed') ?? next
    }
    const summary = plans.summaryForModel(next) as {
      plan: { currentTodo: { stage?: string; skill?: string; scaffoldStep: string } }
    }
    // 关闭 locate 的同一个响应就已经指向 implement 的书，模型不必再问自己在哪一阶段。
    expect(summary.plan.currentTodo.stage).toBe('implement')
    expect(summary.plan.currentTodo.skill).toBe('waw-stage-implement')
    expect(summary.plan.currentTodo.scaffoldStep).toBe('implement')
  })

  it('改标题不会丢阶段', async () => {
    const plans = await setup()
    const plan = plans.create({
      sessionId: 's1',
      userId: 'u1',
      objective: 'x',
      kind: 'problem',
    })
    const first = plan.todos[0]!
    const edited = plans.editTodo('s1', 'u1', first.id, { title: '换个说法' })
    expect(edited?.todos[0]?.title).toBe('换个说法')
    expect(edited?.todos[0]?.stage).toBe(first.stage)
  })

  it('续跑提示同时带 stage 与 skill', async () => {
    const plans = await setup()
    const plan = plans.create({ sessionId: 's1', userId: 'u1', objective: 'x' })
    const prompt = buildPlanContinuationPrompt(plan)
    expect(prompt).toContain('stage="locate"')
    expect(prompt).toContain('skill="waw-stage-locate"')
  })

  it('每个阶段都有实际发布的技能书', () => {
    resetSkillBooksDirCache()
    for (const id of Object.values(STAGE_SKILL_IDS)) {
      const book = readSkillBook(id)
      expect(book.ok, id).toBe(true)
    }
  })
})

describe('stageOfTodo — 早于该字段的旧计划', () => {
  it('按 scaffoldStep 推导', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce' })).toBe('locate')
    expect(stageOfTodo({ scaffoldStep: 'fix' })).toBe('implement')
    expect(stageOfTodo({ scaffoldStep: 'regression' })).toBe('verify')
  })

  it('未知步骤回退 locate', () => {
    expect(stageOfTodo({ scaffoldStep: 'something-new' })).toBe('locate')
  })

  it('显式 stage 优先于 scaffoldStep', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce', stage: 'verify' })).toBe('verify')
  })

  it('忽略不是三阶段之一的值', () => {
    // 旧文件是用户可编辑的 JSON；未知词不能凭空变成一个阶段。
    expect(stageOfTodo({ scaffoldStep: 'fix', stage: 'nonsense' as unknown as 'locate' })).toBe(
      'implement',
    )
  })

  it('阶段 → 书 id 的映射完整', () => {
    expect(stageSkillId({ scaffoldStep: 'evidence' })).toBe('waw-stage-locate')
  })
})
