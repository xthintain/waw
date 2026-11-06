/**
 * The stage column: every todo knows which of the three books it needs.
 *
 * Two properties matter and are easy to break by editing a template: every
 * template row carries a stage, and every stage has a shipped book. The first is
 * asserted through the real tools (a template edit that forgets `stage` fails
 * here), the second against the `skills/` directory itself.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SPEC_SKILL_BY_SCAFFOLD,
  SPEC_TOOL_BY_SCAFFOLD,
  STAGE_BY_SCAFFOLD,
  STAGE_SKILL_IDS,
  stageOfTodo,
  stageSkillId,
} from './stages.js'
import { planTools } from './tools.js'
import { PLAN_TEMPLATES, createPlanService } from './service.js'
import { readPlan, type Plan } from '../plan-goal/store.js'
import { existsSync } from 'node:fs'
import { resolveBuiltinSkillsSource } from '../../plugin-hub/skill-book/builtin.js'
import type { CallToolResult, ToolContext } from '../../agent/types.js'

const ctx = (workspaceRoot: string): ToolContext => ({
  requestId: 'test',
  signal: new AbortController().signal,
  workspaceRoot,
})

function text(res: CallToolResult): string {
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

function json(res: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(res)) as Record<string, unknown>
}

async function setup(): Promise<{
  dir: string
  call: (name: string, args: Record<string, unknown>) => Promise<CallToolResult>
}> {
  const dir = mkdtempSync(join(tmpdir(), 'waw-stages-'))
  const tools = new Map(
    planTools(createPlanService(dir)).map(([def, handler]) => [def.name, handler]),
  )
  return {
    dir,
    call: (name, args) => {
      const handler = tools.get(name)
      if (!handler) throw new Error(`missing tool: ${name}`)
      return handler(args, ctx(dir))
    },
  }
}

type Current = { id: string; stage?: string; skill?: string; scaffoldStep: string }

describe('plan stages', () => {
  it('gives every template row a stage that the scaffold table agrees with', async () => {
    for (const kind of ['project', 'feature', 'problem'] as const) {
      const { dir, call } = await setup()
      await call('cmd::plan::create', { objective: 'x', kind })
      const plan = (await readPlan(dir)) as Plan
      expect(plan.todos.length).toBe(PLAN_TEMPLATES[kind].length)
      for (const todo of plan.todos) {
        expect(todo.stage, `${kind}/${todo.scaffoldStep}`).toBeDefined()
        expect(STAGE_BY_SCAFFOLD[todo.scaffoldStep]).toBe(todo.stage)
      }
    }
  })

  it('starts a feature plan on the spec book the model receives', async () => {
    const { call } = await setup()
    const res = json(await call('cmd::plan::create', { objective: 'x' })) as {
      plan: { currentTodo: Current }
    }
    expect(res.plan.currentTodo.stage).toBe('locate')
    expect(res.plan.currentTodo.skill).toBe('waw-spec-specify')
    expect(res.plan.currentTodo.scaffoldStep).toBe('specify')
  })

  it('moves to the next stage when the current one is closed', async () => {
    const { dir, call } = await setup()
    await call('cmd::plan::create', { objective: 'x', kind: 'feature' })
    const plan = (await readPlan(dir)) as Plan
    const locate = plan.todos.filter((t) => t.stage === 'locate').map((t) => t.id)
    expect(locate).toHaveLength(5)

    let last: { plan: { currentTodo: Current } } | null = null
    for (const id of locate) {
      last = json(await call('cmd::plan::update_todo', { todoId: id, status: 'completed' })) as {
        plan: { currentTodo: Current }
      }
    }
    // The very response that closes the last locate todo already points at the
    // implement book — the model never has to ask which stage it is in.
    expect(last?.plan.currentTodo.stage).toBe('implement')
    expect(last?.plan.currentTodo.skill).toBe('waw-spec-implement')
    expect(last?.plan.currentTodo.scaffoldStep).toBe('spec-implement')
  })

  it('lets the model rename a todo without losing its stage', async () => {
    const { dir, call } = await setup()
    await call('cmd::plan::create', { objective: 'x', kind: 'problem' })
    const plan = (await readPlan(dir)) as Plan
    const first = plan.todos[0]!
    await call('cmd::plan::update_todo', { todoId: first.id, title: '换个说法' })
    const after = (await readPlan(dir)) as Plan
    expect(after.todos[0]!.title).toBe('换个说法')
    expect(after.todos[0]!.stage).toBe(first.stage)
  })
})

describe('stageOfTodo — plans that predate the field', () => {
  it('derives the stage from the scaffold step', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce' })).toBe('locate')
    expect(stageOfTodo({ scaffoldStep: 'fix' })).toBe('implement')
    expect(stageOfTodo({ scaffoldStep: 'regression' })).toBe('verify')
  })

  it('falls back to locate for an unknown step', () => {
    expect(stageOfTodo({ scaffoldStep: 'something-new' })).toBe('locate')
  })

  it('prefers an explicit stage over the scaffold step', () => {
    expect(stageOfTodo({ scaffoldStep: 'reproduce', stage: 'verify' })).toBe('verify')
  })

  it('ignores a stage value that is not one of the three', () => {
    // Old files are user-editable JSON; an unknown word must not become one.
    expect(stageOfTodo({ scaffoldStep: 'fix', stage: 'nonsense' as unknown as 'locate' })).toBe(
      'implement',
    )
  })

  it('maps every stage to a book that actually ships', () => {
    const source = resolveBuiltinSkillsSource()
    if (!source) throw new Error('the repo must ship tui/skills')
    for (const id of Object.values(STAGE_SKILL_IDS)) {
      expect(existsSync(join(source, id, 'SKILL.md')), id).toBe(true)
    }
    expect(stageSkillId({ scaffoldStep: 'evidence' })).toBe('waw-stage-locate')
  })

  it('ships a spec book for every spec-kit step', () => {
    const source = resolveBuiltinSkillsSource()
    if (!source) throw new Error('the repo must ship tui/skills')
    for (const [step, id] of Object.entries(SPEC_SKILL_BY_SCAFFOLD)) {
      expect(existsSync(join(source, id, 'SKILL.md')), `${step} → ${id}`).toBe(true)
      expect(stageSkillId({ scaffoldStep: step })).toBe(id)
    }
    // Every spec step names the capability tool that carries that book, so the
    // continuation prompt can stop telling the model to skill::read it.
    expect(Object.keys(SPEC_TOOL_BY_SCAFFOLD).sort()).toEqual(
      Object.keys(SPEC_SKILL_BY_SCAFFOLD).sort(),
    )
  })
})
